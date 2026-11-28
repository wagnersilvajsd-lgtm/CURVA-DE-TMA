import * as XLSX from 'xlsx';
import type {AttendanceRecord, ParsedWorkbookResult, Segment} from '../types/operations';

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Regras estritas: usar APENAS "Data da Entrada" (início) e "Data do Encerramento" (fim).
// Ignorar qualquer coluna de "Duração" ou "Data do Atendimento".
const COLUMN_ALIASES = {
  entryDate: ['data da entrada', 'data de entrada', 'data entrada'],
  closingDate: [
    'data do encerramento',
    'data de encerramento',
    'data encerramento',
    'encerramento',
  ],
  agent: ['atendente', 'operador', 'agente', 'consultor', 'responsavel', 'colaborador'],
  customerNumber: [
    'numero',
    'numero do cliente',
    'numero cliente',
    'telefone',
    'celular',
    'contato',
    'fone',
  ],
  protocol: ['protocolo', 'id atendimento', 'ticket', 'chamado', 'codigo'],
  queue: ['fila de atendimento', 'fila atendimento', 'fila', 'skill', 'departamento', 'grupo'],
  disconnectReason: [
    'desligamento',
    'deligamento',
    'quem desligou',
    'motivo desligamento',
    'encerrado por',
    'finalizacao',
  ],
  surveyTransfer: [
    'transferencia para pesquisa',
    'transferencia pesquisa',
    'transf pesquisa',
    'pesquisa',
    'ura pesquisa',
    'pesquisa satisfacao',
  ],
  chatbotSource: [
    'chatbot',
    'origem chatbot',
    'origem',
    'canal',
    'canal de entrada',
    'plataforma',
    'origem cliente',
  ],
} as const;

type ColumnKey = keyof typeof COLUMN_ALIASES;

function buildHeaderMap(headers: string[]): Partial<Record<ColumnKey, string>> {
  const map: Partial<Record<ColumnKey, string>> = {};
  const usedRawHeaders = new Set<string>();
  const normalizedHeaders = headers.map((h) => ({raw: h, norm: normalizeHeader(h)}));

  const isAllowedForKey = (key: ColumnKey, norm: string): boolean => {
    // Never accept "Data do Atendimento", "Duração", etc. for entryDate or closingDate
    if (key === 'entryDate') {
      if (
        norm.includes('atendimento') ||
        norm.includes('encerramento') ||
        norm.includes('fim') ||
        norm.includes('final') ||
        norm.includes('duracao')
      ) {
        return false;
      }
      return norm.includes('entrada');
    }
    if (key === 'closingDate') {
      if (
        norm.includes('atendimento') ||
        norm.includes('entrada') ||
        norm.includes('duracao')
      ) {
        return false;
      }
      return norm.includes('encerramento');
    }
    return true;
  };

  (Object.keys(COLUMN_ALIASES) as ColumnKey[]).forEach((key) => {
    const aliases = COLUMN_ALIASES[key];
    // Exact normalized match first
    for (const alias of aliases) {
      const found = normalizedHeaders.find(
        (h) => !usedRawHeaders.has(h.raw) && h.norm === alias && isAllowedForKey(key, h.norm),
      );
      if (found) {
        map[key] = found.raw;
        usedRawHeaders.add(found.raw);
        return;
      }
    }
    // Partial substring match second
    for (const alias of aliases) {
      const found = normalizedHeaders.find(
        (h) =>
          !usedRawHeaders.has(h.raw) &&
          isAllowedForKey(key, h.norm) &&
          (h.norm.includes(alias) || (alias.length >= 5 && alias.includes(h.norm) && h.norm.length >= 4)),
      );
      if (found) {
        map[key] = found.raw;
        usedRawHeaders.add(found.raw);
        return;
      }
    }
  });

  return map;
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

export interface ParsedBrazilianDateTime {
  utcMs: number;
  isoDate: string; // YYYY-MM-DD
  dateDisplay: string; // DD/MM/YYYY
  timeDisplay: string; // HH:mm:ss
  dateTimeDisplay: string; // DD/MM/YYYY HH:mm:ss
  hour: number;
  minute: number;
  second: number;
  hasTime: boolean;
}

function buildValidatedDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  hasTime: boolean,
): ParsedBrazilianDateTime | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    return null;
  }
  if (year < 1970 || year > 2100) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  const isoDate = `${year}-${pad2(month)}-${pad2(day)}`;
  const dateDisplay = `${pad2(day)}/${pad2(month)}/${year}`;
  const timeDisplay = `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
  return {
    utcMs,
    isoDate,
    dateDisplay,
    timeDisplay,
    dateTimeDisplay: hasTime ? `${dateDisplay} ${timeDisplay}` : dateDisplay,
    hour,
    minute,
    second,
    hasTime,
  };
}

/**
 * Faz o parse manual no padrão brasileiro "DD/MM/YYYY HH:mm" ou "DD/MM/YYYY HH:mm:ss"
 * (sem usar `new Date(string)` para nunca inverter dia e mês).
 * Para células numéricas seriais do Excel, usa `XLSX.SSF.parse_date_code` diretamente.
 */
export function parseBrazilianDateTime(
  rawVal: unknown,
  fmtVal?: unknown,
): ParsedBrazilianDateTime | null {
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    return buildValidatedDateTime(
      rawVal.getFullYear(),
      rawVal.getMonth() + 1,
      rawVal.getDate(),
      rawVal.getHours(),
      rawVal.getMinutes(),
      rawVal.getSeconds(),
      true,
    );
  }

  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 20000 && rawVal <= 100000) {
    const parsed = XLSX.SSF.parse_date_code(rawVal);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const fmtStr = String(fmtVal ?? '');
      const hasTime = rawVal % 1 !== 0 || fmtStr.includes(':');
      return buildValidatedDateTime(
        parsed.y,
        parsed.m,
        parsed.d,
        parsed.H ?? 0,
        parsed.M ?? 0,
        Math.round(parsed.S ?? 0) % 60,
        hasTime,
      );
    }
  }

  const candidate =
    typeof rawVal === 'string' && rawVal.trim() !== ''
      ? rawVal.trim()
      : String(fmtVal ?? '').trim();

  if (!candidate) return null;

  // Padrão brasileiro manual: DD/MM/YYYY HH:mm(:ss) ou DD-MM-YYYY HH:mm(:ss)
  const brMatch = candidate.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    let year = Number(brMatch[3]);
    if (year < 100) year += 2000;
    const hasTime = brMatch[4] !== undefined && brMatch[5] !== undefined;
    const hour = hasTime ? Number(brMatch[4]) : 0;
    const minute = hasTime ? Number(brMatch[5]) : 0;
    const second = brMatch[6] !== undefined ? Number(brMatch[6]) : 0;
    return buildValidatedDateTime(year, month, day, hour, minute, second, hasTime);
  }

  // Fallback explícito apenas para formato ISO YYYY-MM-DD HH:mm(:ss)
  const isoMatch = candidate.match(
    /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hasTime = isoMatch[4] !== undefined && isoMatch[5] !== undefined;
    const hour = hasTime ? Number(isoMatch[4]) : 0;
    const minute = hasTime ? Number(isoMatch[5]) : 0;
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;
    return buildValidatedDateTime(year, month, day, hour, minute, second, hasTime);
  }

  return null;
}

export function formatSecondsToClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }
  return `${pad2(m)}:${pad2(s)}`;
}

function parseSheetRows(
  sheet: XLSX.WorkSheet,
  segment: Segment,
  sheetName: string,
): {records: AttendanceRecord[]; warnings: string[]; invalidDurationCount: number} {
  const warnings: string[] = [];
  let invalidDurationCount = 0;

  const formattedRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    raw: false,
    defval: '',
  });
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    raw: true,
    defval: '',
  });

  if (formattedRows.length === 0) {
    warnings.push(`A aba "${sheetName}" está vazia.`);
    return {records: [], warnings, invalidDurationCount};
  }

  const headers = Object.keys(formattedRows[0]);
  const colMap = buildHeaderMap(headers);

  if (!colMap.entryDate) {
    warnings.push(`Aba "${sheetName}": coluna "DATA DA ENTRADA" não encontrada.`);
  }
  if (!colMap.closingDate) {
    warnings.push(`Aba "${sheetName}": coluna "DATA DO ENCERRAMENTO" não encontrada.`);
  }

  const records: AttendanceRecord[] = [];

  for (let i = 0; i < formattedRows.length; i++) {
    const fmtRow = formattedRows[i];
    const rawRow = rawRows[i] ?? fmtRow;

    const getVal = (key: ColumnKey): {fmt: unknown; raw: unknown} => {
      const col = colMap[key];
      if (!col) return {fmt: '', raw: ''};
      return {fmt: fmtRow[col], raw: rawRow[col]};
    };

    const entryDateVal = getVal('entryDate');
    const closeDateVal = getVal('closingDate');
    const agentVal = getVal('agent');
    const numVal = getVal('customerNumber');
    const protocolVal = getVal('protocol');
    const queueVal = getVal('queue');
    const disconnectVal = getVal('disconnectReason');
    const surveyVal = getVal('surveyTransfer');
    const chatbotVal = getVal('chatbotSource');

    // Skip completely blank lines
    const hasAnyContent = [
      entryDateVal.fmt,
      closeDateVal.fmt,
      agentVal.fmt,
      protocolVal.fmt,
    ].some((v) => String(v ?? '').trim() !== '');

    if (!hasAnyContent) continue;

    // Parse estritamente manual de "Data da Entrada" e "Data do Encerramento"
    const startDt = parseBrazilianDateTime(entryDateVal.raw, entryDateVal.fmt);
    const endDt = parseBrazilianDateTime(closeDateVal.raw, closeDateVal.fmt);

    // Duração = (Data do Encerramento - Data da Entrada).
    // Se diferença < 0 ou alguma das duas datas estiver vazia/inválida, desconsidera no cálculo do TMA (null).
    let durationSeconds: number | null = null;
    let durationFormatted = '-';

    if (startDt && endDt && startDt.hasTime && endDt.hasTime) {
      const diffSeconds = Math.round((endDt.utcMs - startDt.utcMs) / 1000);
      if (diffSeconds >= 0) {
        durationSeconds = diffSeconds;
        durationFormatted = formatSecondsToClock(diffSeconds);
      } else {
        durationFormatted = 'Inválido';
        invalidDurationCount++;
      }
    } else {
      invalidDurationCount++;
    }

    const agent = String(agentVal.fmt ?? '').trim() || 'Não informado';
    const customerNumber = String(numVal.fmt ?? '').trim() || '-';
    const protocol = String(protocolVal.fmt ?? '').trim() || `${segment.toUpperCase()}-${i + 1}`;
    const queue = String(queueVal.fmt ?? '').trim() || 'Geral';
    const disconnectReason = String(disconnectVal.fmt ?? '').trim() || 'Não informado';

    const record: AttendanceRecord = {
      id: `${segment}-${i + 1}-${protocol}`,
      segment,
      entryTimeRaw: String(entryDateVal.fmt ?? ''),
      entryHour: startDt ? startDt.hour : 0,
      entryMinute: startDt ? startDt.minute : 0,
      entryTimeFormatted: startDt ? startDt.timeDisplay : '00:00:00',
      attendanceDate: startDt ? startDt.isoDate : 'Sem data',
      attendanceDateDisplay: startDt ? startDt.dateDisplay : '-',
      closingDateDisplay: endDt ? endDt.dateTimeDisplay : String(closeDateVal.fmt ?? '').trim() || '-',
      durationSeconds,
      durationFormatted,
      agent,
      customerNumber,
      protocol,
      queue,
      disconnectReason,
    };

    if (segment === 'voice') {
      record.surveyTransfer = String(surveyVal.fmt ?? '').trim() || 'Não informado';
    } else {
      record.chatbotSource = String(chatbotVal.fmt ?? '').trim() || 'Não informado';
    }

    records.push(record);
  }

  return {records, warnings, invalidDurationCount};
}

export async function parseSpreadsheetFile(file: File): Promise<ParsedWorkbookResult> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, {type: 'array', cellDates: false});

  const sheetNames = workbook.SheetNames;
  if (sheetNames.length === 0) {
    throw new Error('A planilha não possui nenhuma aba legível.');
  }

  // Locate VOICE and CHAT sheets by name first, then fall back to Tab 1 = VOICE, Tab 2 = CHAT
  const findByKeyword = (keyword: string, exclude?: string) =>
    sheetNames.find(
      (name) => name !== exclude && normalizeHeader(name).includes(keyword),
    );

  let voiceSheetName = findByKeyword('voice') ?? findByKeyword('voz') ?? findByKeyword('ligac');
  let chatSheetName = findByKeyword('chat', voiceSheetName);

  if (!voiceSheetName && sheetNames.length >= 1) {
    voiceSheetName = sheetNames[0] !== chatSheetName ? sheetNames[0] : undefined;
  }
  if (!chatSheetName && sheetNames.length >= 2) {
    chatSheetName = sheetNames.find((n) => n !== voiceSheetName);
  }

  const allRecords: AttendanceRecord[] = [];
  const warnings: string[] = [];
  let voiceCount = 0;
  let chatCount = 0;
  let invalidDurationCount = 0;

  if (voiceSheetName && workbook.Sheets[voiceSheetName]) {
    const parsedVoice = parseSheetRows(workbook.Sheets[voiceSheetName], 'voice', voiceSheetName);
    allRecords.push(...parsedVoice.records);
    voiceCount = parsedVoice.records.length;
    warnings.push(...parsedVoice.warnings);
    invalidDurationCount += parsedVoice.invalidDurationCount;
  }

  if (chatSheetName && workbook.Sheets[chatSheetName]) {
    const parsedChat = parseSheetRows(workbook.Sheets[chatSheetName], 'chat', chatSheetName);
    allRecords.push(...parsedChat.records);
    chatCount = parsedChat.records.length;
    warnings.push(...parsedChat.warnings);
    invalidDurationCount += parsedChat.invalidDurationCount;
  }

  if (allRecords.length === 0) {
    throw new Error(
      'Nenhum registro válido foi encontrado. Verifique se as abas VOICE e CHAT possuem cabeçalhos na primeira linha.',
    );
  }

  return {
    fileName: file.name,
    records: allRecords,
    voiceCount,
    chatCount,
    detectedSheets: {
      voice: voiceSheetName,
      chat: chatSheetName,
    },
    warnings,
    invalidDurationCount,
    isSample: false,
  };
}

// Deterministic pseudo-random generator for clean, reproducible example spreadsheet
function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function formatUtcAsBrDateTime(utcMs: number): string {
  const d = new Date(utcMs);
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(
    d.getUTCHours(),
  )}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

function buildSampleRawSheets(): {
  voiceRows: Record<string, string>[];
  chatRows: Record<string, string>[];
} {
  const rand = mulberry32(20261122);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];

  const dates = [
    {y: 2026, m: 11, d: 16},
    {y: 2026, m: 11, d: 17},
    {y: 2026, m: 11, d: 18},
    {y: 2026, m: 11, d: 19},
    {y: 2026, m: 11, d: 20},
  ];

  const voiceAgents = [
    'Ana Paula Costa',
    'Bruno Henrique',
    'Camila Ferreira',
    'Diego Almeida',
    'Eduarda Lima',
    'Felipe Souza',
  ];
  const chatAgents = [
    'Gabriela Martins',
    'Henrique Rocha',
    'Isabela Ribeiro',
    'João Pedro Nunes',
    'Camila Ferreira',
    'Lucas Barbosa',
  ];

  const voiceQueues = ['Suporte N1', 'Financeiro', 'Retenção', 'Vendas'];
  const chatQueues = ['Suporte Digital', 'Dúvidas Produto', 'Financeiro Chat', 'Pós-Venda'];
  const disconnects = ['Cliente', 'Atendente', 'Sistema / Queda'];
  const surveyOptions = ['Sim', 'Sim', 'Sim', 'Não', 'Não'];
  const chatbotOrigins = ['WhatsApp', 'WhatsApp', 'Site do Produto', 'Site do Produto', 'WhatsApp'];

  const hourWeights: {hour: number; weight: number; tmaFactor: number}[] = [
    {hour: 7, weight: 2, tmaFactor: 0.78},
    {hour: 8, weight: 6, tmaFactor: 0.86},
    {hour: 9, weight: 12, tmaFactor: 0.96},
    {hour: 10, weight: 22, tmaFactor: 1.24},
    {hour: 11, weight: 19, tmaFactor: 1.18},
    {hour: 12, weight: 10, tmaFactor: 0.94},
    {hour: 13, weight: 11, tmaFactor: 0.98},
    {hour: 14, weight: 24, tmaFactor: 1.32},
    {hour: 15, weight: 21, tmaFactor: 1.25},
    {hour: 16, weight: 15, tmaFactor: 1.08},
    {hour: 17, weight: 11, tmaFactor: 0.96},
    {hour: 18, weight: 7, tmaFactor: 0.88},
    {hour: 19, weight: 4, tmaFactor: 0.82},
    {hour: 20, weight: 2, tmaFactor: 0.75},
  ];

  const weightedHours: number[] = [];
  const tmaFactorByHour = new Map<number, number>();
  for (const hw of hourWeights) {
    tmaFactorByHour.set(hw.hour, hw.tmaFactor);
    for (let k = 0; k < hw.weight; k++) weightedHours.push(hw.hour);
  }

  const formatPhone = () => {
    const ddd = pick(['11', '21', '31', '41', '51', '81']);
    const p1 = Math.floor(90000 + rand() * 9999);
    const p2 = Math.floor(1000 + rand() * 8999);
    return `(${ddd}) ${p1}-${p2}`;
  };

  const voiceRows: Record<string, string>[] = [];
  const chatRows: Record<string, string>[] = [];

  for (let i = 0; i < 240; i++) {
    const dateObj = pick(dates);
    const hour = pick(weightedHours);
    const min = Math.floor(rand() * 60);
    const sec = Math.floor(rand() * 60);
    const tmaFactor = tmaFactorByHour.get(hour) ?? 1;
    const baseDuration = 190 + rand() * 260;
    const durSec = Math.round(baseDuration * tmaFactor);

    const startUtc = Date.UTC(dateObj.y, dateObj.m - 1, dateObj.d, hour, min, sec);
    const endUtc = startUtc + durSec * 1000;

    voiceRows.push({
      'DATA DA ENTRADA': formatUtcAsBrDateTime(startUtc),
      'DATA DO ENCERRAMENTO': formatUtcAsBrDateTime(endUtc),
      ATENDENTE: pick(voiceAgents),
      NÚMERO: formatPhone(),
      PROTOCOLO: `202611${pad2(hour)}${String(1000 + i)}`,
      'FILA DE ATENDIMENTO': pick(voiceQueues),
      DELIGAMENTO: pick(disconnects),
      'TRANSFERENCIA PARA PESQUISA': pick(surveyOptions),
    });
  }

  for (let i = 0; i < 210; i++) {
    const dateObj = pick(dates);
    const hour = pick(weightedHours);
    const min = Math.floor(rand() * 60);
    const sec = Math.floor(rand() * 60);
    const tmaFactor = tmaFactorByHour.get(hour) ?? 1;
    const chatbot = pick(chatbotOrigins);
    const channelFactor = chatbot === 'Site do Produto' ? 0.88 : 1.12;
    const baseDuration = 280 + rand() * 340;
    const durSec = Math.round(baseDuration * tmaFactor * channelFactor);

    const startUtc = Date.UTC(dateObj.y, dateObj.m - 1, dateObj.d, hour, min, sec);
    const endUtc = startUtc + durSec * 1000;

    chatRows.push({
      'DATA DA ENTRADA': formatUtcAsBrDateTime(startUtc),
      'DATA DO ENCERRAMENTO': formatUtcAsBrDateTime(endUtc),
      ATENDENTE: pick(chatAgents),
      NÚMERO: formatPhone(),
      PROTOCOLO: `CH2026${pad2(hour)}${String(5000 + i)}`,
      'FILA DE ATENDIMENTO': pick(chatQueues),
      DELIGAMENTO: pick(disconnects),
      CHATBOT: chatbot,
    });
  }

  return {voiceRows, chatRows};
}

export function generateSampleWorkbookResult(): ParsedWorkbookResult {
  const {voiceRows, chatRows} = buildSampleRawSheets();
  const wb = XLSX.utils.book_new();
  const wsVoice = XLSX.utils.json_to_sheet(voiceRows);
  const wsChat = XLSX.utils.json_to_sheet(chatRows);
  XLSX.utils.book_append_sheet(wb, wsVoice, 'VOICE');
  XLSX.utils.book_append_sheet(wb, wsChat, 'CHAT');

  const parsedVoice = parseSheetRows(wsVoice, 'voice', 'VOICE');
  const parsedChat = parseSheetRows(wsChat, 'chat', 'CHAT');

  return {
    fileName: 'planilha_exemplo_voice_chat.xlsx',
    records: [...parsedVoice.records, ...parsedChat.records],
    voiceCount: parsedVoice.records.length,
    chatCount: parsedChat.records.length,
    detectedSheets: {voice: 'VOICE', chat: 'CHAT'},
    warnings: [],
    invalidDurationCount: parsedVoice.invalidDurationCount + parsedChat.invalidDurationCount,
    isSample: true,
  };
}

export function downloadTemplateWorkbook(): void {
  const {voiceRows, chatRows} = buildSampleRawSheets();
  const wb = XLSX.utils.book_new();
  const wsVoice = XLSX.utils.json_to_sheet(voiceRows);
  const wsChat = XLSX.utils.json_to_sheet(chatRows);

  wsVoice['!cols'] = [
    {wch: 22},
    {wch: 22},
    {wch: 22},
    {wch: 18},
    {wch: 18},
    {wch: 22},
    {wch: 18},
    {wch: 28},
  ];
  wsChat['!cols'] = [
    {wch: 22},
    {wch: 22},
    {wch: 22},
    {wch: 18},
    {wch: 18},
    {wch: 22},
    {wch: 18},
    {wch: 20},
  ];

  XLSX.utils.book_append_sheet(wb, wsVoice, 'VOICE');
  XLSX.utils.book_append_sheet(wb, wsChat, 'CHAT');
  XLSX.writeFile(wb, 'modelo_planilha_voice_chat.xlsx');
}

export function exportRecordsWorkbook(records: AttendanceRecord[], fileName = 'relatorio_tma_filtrado.xlsx'): void {
  const wb = XLSX.utils.book_new();
  const voiceRecords = records
    .filter((r) => r.segment === 'voice')
    .map((r) => ({
      'DATA DA ENTRADA': `${r.attendanceDateDisplay} ${r.entryTimeFormatted}`,
      'DATA DO ENCERRAMENTO': r.closingDateDisplay,
      'DURAÇÃO CALCULADA': r.durationFormatted,
      ATENDENTE: r.agent,
      NÚMERO: r.customerNumber,
      PROTOCOLO: r.protocol,
      'FILA DE ATENDIMENTO': r.queue,
      DELIGAMENTO: r.disconnectReason,
      'TRANSFERENCIA PARA PESQUISA': r.surveyTransfer ?? '',
    }));

  const chatRecords = records
    .filter((r) => r.segment === 'chat')
    .map((r) => ({
      'DATA DA ENTRADA': `${r.attendanceDateDisplay} ${r.entryTimeFormatted}`,
      'DATA DO ENCERRAMENTO': r.closingDateDisplay,
      'DURAÇÃO CALCULADA': r.durationFormatted,
      ATENDENTE: r.agent,
      NÚMERO: r.customerNumber,
      PROTOCOLO: r.protocol,
      'FILA DE ATENDIMENTO': r.queue,
      DELIGAMENTO: r.disconnectReason,
      CHATBOT: r.chatbotSource ?? '',
    }));

  if (voiceRecords.length > 0) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(voiceRecords), 'VOICE');
  }
  if (chatRecords.length > 0) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(chatRecords), 'CHAT');
  }
  XLSX.writeFile(wb, fileName);
}
