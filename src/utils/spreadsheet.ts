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

// Regras estritas:
// - Voice: usar "Data do inicio do atendimento" (início) e "Data do Encerramento do atendimento" (fim).
// - Chat: usar "Data da Entrada" (início) e "Data do Encerramento" (fim).
// Ignorar colunas de duração pronta ("Duraçãodo Atend.", "Duração") ou "Data do Atendimento" genérica.
const COLUMN_ALIASES = {
  entryDate: [
    'data do inicio do atendimento',
    'data de inicio do atendimento',
    'data inicio do atendimento',
    'inicio do atendimento',
    'data da entrada',
    'data de entrada',
    'data entrada',
  ],
  closingDate: [
    'data do encerramento do atendimento',
    'data de encerramento do atendimento',
    'data encerramento do atendimento',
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
  protocol: [
    'protocolo',
    'uniqueid',
    'unique id',
    'id atendimento',
    'ticket',
    'chamado',
    'codigo',
  ],
  waitSeconds: [
    'espera em seg',
    'espera em segundos',
    'tempo de espera',
    'espera seg',
    'espera',
  ],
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
    'transf pesquisa',
    'transferencia para pesquisa',
    'transferencia pesquisa',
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

function isAllowedForKey(key: ColumnKey, norm: string): boolean {
  if (key === 'entryDate') {
    if (
      norm.includes('encerramento') ||
      norm.includes('fim') ||
      norm.includes('final') ||
      norm.includes('duracao') ||
      norm.includes('espera')
    ) {
      return false;
    }
    // Aceita "Data da Entrada" OU "Data do inicio do atendimento", mas rejeita "Data do Atendimento" genérica sem "inicio"
    return (
      norm.includes('entrada') ||
      (norm.includes('inicio') && norm.includes('atendimento')) ||
      norm === 'data inicio' ||
      norm === 'data de inicio' ||
      norm === 'inicio'
    );
  }
  if (key === 'closingDate') {
    if (
      norm.includes('entrada') ||
      norm.includes('inicio') ||
      norm.includes('duracao') ||
      norm.includes('espera')
    ) {
      return false;
    }
    return norm.includes('encerramento');
  }
  if (key === 'waitSeconds') {
    if (
      norm.includes('duracao') ||
      norm.includes('entrada') ||
      norm.includes('encerramento') ||
      norm.includes('inicio')
    ) {
      return false;
    }
    return norm.includes('espera');
  }
  if (key === 'customerNumber') {
    if (norm.includes('protocolo') || norm.includes('unique')) return false;
    return true;
  }
  return true;
}

function buildHeaderMap(headers: string[]): Partial<Record<ColumnKey, string>> {
  const map: Partial<Record<ColumnKey, string>> = {};
  const usedRawHeaders = new Set<string>();
  const normalizedHeaders = headers.map((h) => ({raw: h, norm: normalizeHeader(h)}));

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

const ATTENDANCE_HEADER_HINTS = [
  'numero',
  'atendente',
  'data do inicio do atendimento',
  'data do encerramento do atendimento',
  'data da entrada',
  'data do encerramento',
  'espera em seg',
  'fila de atendimento',
  'desligamento',
  'deligamento',
  'transf pesquisa',
  'uniqueid',
  'protocolo',
  'chatbot',
];

function resolveHeadersFromMatrix(matrix: unknown[][]): {
  headerRowIdx: number;
  headers: string[];
} {
  if (matrix.length === 0) {
    return {headerRowIdx: 0, headers: []};
  }

  let headerRowIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(15, matrix.length);
  for (let r = 0; r < maxScan; r++) {
    const row = matrix[r] ?? [];
    const normCells = row.map((c) => normalizeHeader(c)).filter(Boolean);
    if (normCells.length < 2) continue;
    let score = 0;
    for (const hint of ATTENDANCE_HEADER_HINTS) {
      if (normCells.some((c) => c === hint || c.includes(hint))) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = r;
    }
  }

  const rawHeaderCells = matrix[headerRowIdx] ?? [];
  const seenHeaders = new Map<string, number>();
  const headers = rawHeaderCells.map((cell, idx) => {
    const base = String(cell ?? '').trim() || `Coluna_${idx + 1}`;
    const count = seenHeaders.get(base) ?? 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  return {headerRowIdx, headers};
}

function getPreviewRange(sheet: XLSX.WorkSheet, maxRows = 15): XLSX.Range | number {
  const ref = sheet['!ref'];
  if (!ref) return 0;
  try {
    const decoded = XLSX.utils.decode_range(ref);
    decoded.e.r = Math.min(decoded.e.r, decoded.s.r + maxRows - 1);
    return decoded;
  } catch {
    return 0;
  }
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
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[,\sT\-]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/,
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
    /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[,\sT\-]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/,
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

function parseWaitSeconds(rawVal: unknown, fmtVal: unknown): number | null {
  if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
    return rawVal >= 0 ? Math.round(rawVal) : null;
  }
  const text = String(fmtVal ?? rawVal ?? '').trim();
  if (!text || text === '-') return null;

  // Format HH:mm:ss or mm:ss
  const clockMatch = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (clockMatch) {
    if (clockMatch[3] !== undefined) {
      return Number(clockMatch[1]) * 3600 + Number(clockMatch[2]) * 60 + Number(clockMatch[3]);
    }
    return Number(clockMatch[1]) * 60 + Number(clockMatch[2]);
  }

  const cleaned = text.replace(/s(eg)?\.?$/i, '').replace(',', '.').trim();
  const num = Number(cleaned);
  if (Number.isFinite(num) && num >= 0) {
    return Math.round(num);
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

  const fmtMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: false,
    defval: '',
  });
  const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: '',
  });

  const {headerRowIdx, headers} = resolveHeadersFromMatrix(fmtMatrix);

  if (headers.length === 0 || fmtMatrix.length <= headerRowIdx + 1) {
    warnings.push(`A aba "${sheetName}" está vazia.`);
    return {records: [], warnings, invalidDurationCount};
  }

  const colMap = buildHeaderMap(headers);
  const colIndexMap: Partial<Record<ColumnKey, number>> = {};
  (Object.keys(colMap) as ColumnKey[]).forEach((key) => {
    const headerName = colMap[key];
    if (headerName !== undefined) {
      const idx = headers.indexOf(headerName);
      if (idx >= 0) colIndexMap[key] = idx;
    }
  });

  if (colIndexMap.entryDate === undefined) {
    warnings.push(
      `Aba "${sheetName}": coluna de início ("Data do inicio do atendimento" ou "DATA DA ENTRADA") não encontrada.`,
    );
  }
  if (colIndexMap.closingDate === undefined) {
    warnings.push(
      `Aba "${sheetName}": coluna de encerramento ("Data do Encerramento do atendimento" ou "DATA DO ENCERRAMENTO") não encontrada.`,
    );
  }

  const records: AttendanceRecord[] = [];
  let rowSeq = 0;

  for (let r = headerRowIdx + 1; r < fmtMatrix.length; r++) {
    const fmtCells = fmtMatrix[r];
    if (!fmtCells || fmtCells.length === 0) continue;
    const rawCells = rawMatrix[r] ?? fmtCells;

    const getVal = (key: ColumnKey): {fmt: unknown; raw: unknown} => {
      const idx = colIndexMap[key];
      if (idx === undefined) return {fmt: '', raw: ''};
      return {fmt: fmtCells[idx] ?? '', raw: rawCells[idx] ?? ''};
    };

    const entryDateVal = getVal('entryDate');
    const closeDateVal = getVal('closingDate');
    const agentVal = getVal('agent');
    const numVal = getVal('customerNumber');
    const protocolVal = getVal('protocol');
    const waitVal = getVal('waitSeconds');
    const queueVal = getVal('queue');
    const disconnectVal = getVal('disconnectReason');
    const surveyVal = getVal('surveyTransfer');
    const chatbotVal = getVal('chatbotSource');

    const agentText = String(agentVal.fmt ?? '').trim();
    const agentNorm = agentText.toLowerCase();

    // Skip completely blank lines or summary/total footer rows
    const hasDates =
      String(entryDateVal.fmt ?? '').trim() !== '' || String(closeDateVal.fmt ?? '').trim() !== '';
    if (!hasDates && (agentNorm === 'total' || agentNorm === 'totais' || agentNorm === 'media')) {
      continue;
    }

    const hasAnyContent = [
      entryDateVal.fmt,
      closeDateVal.fmt,
      agentVal.fmt,
      protocolVal.fmt,
      numVal.fmt,
    ].some((v) => String(v ?? '').trim() !== '');

    if (!hasAnyContent) continue;
    rowSeq++;

    // Parse estritamente manual de "Data do inicio do atendimento" / "Data da Entrada" e "Data do Encerramento"
    const startDt = parseBrazilianDateTime(entryDateVal.raw, entryDateVal.fmt);
    const endDt = parseBrazilianDateTime(closeDateVal.raw, closeDateVal.fmt);

    // Duração = (Data do Encerramento - Data de Início/Entrada).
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

    const agent = agentText || 'Não informado';
    const customerNumber = String(numVal.fmt ?? '').trim() || '-';
    const protocol = String(protocolVal.fmt ?? '').trim() || `${segment.toUpperCase()}-${rowSeq}`;
    const queue = String(queueVal.fmt ?? '').trim() || 'Geral';
    const disconnectReason = String(disconnectVal.fmt ?? '').trim() || 'Não informado';
    const waitSeconds = colIndexMap.waitSeconds !== undefined ? parseWaitSeconds(waitVal.raw, waitVal.fmt) : null;

    const record: AttendanceRecord = {
      id: `${segment}-${rowSeq}-${protocol}`,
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
      waitSeconds,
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

function detectSingleSheetSegment(sheet: XLSX.WorkSheet): Segment {
  const previewMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: false,
    defval: '',
    range: getPreviewRange(sheet, 15),
  });
  const {headers} = resolveHeadersFromMatrix(previewMatrix);
  const normHeaders = headers.map((h) => normalizeHeader(h));
  const hasVoiceSignature = normHeaders.some(
    (h) =>
      h.includes('uniqueid') ||
      h.includes('unique id') ||
      h.includes('transf pesquisa') ||
      h.includes('transferencia para pesquisa') ||
      h.includes('espera em seg') ||
      h.includes('inicio do atendimento'),
  );
  if (hasVoiceSignature) return 'voice';
  const hasChatSignature = normHeaders.some((h) => h.includes('chatbot'));
  if (hasChatSignature) return 'chat';
  return 'voice';
}

export async function parseSpreadsheetFile(file: File): Promise<ParsedWorkbookResult> {
  const buffer = await file.arrayBuffer();
  let workbook: XLSX.WorkBook;

  if (file.name.toLowerCase().endsWith('.csv')) {
    const bytes = new Uint8Array(buffer);
    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.includes('\uFFFD')) {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
    const firstLine = text.split(/\r?\n/)[0] ?? '';
    const semicolonCount = (firstLine.match(/;/g) ?? []).length;
    const commaCount = (firstLine.match(/,/g) ?? []).length;
    workbook = XLSX.read(text, {
      type: 'string',
      cellDates: false,
      FS: semicolonCount > commaCount ? ';' : undefined,
    });
  } else {
    workbook = XLSX.read(buffer, {type: 'array', cellDates: false});
  }

  const sheetNames = workbook.SheetNames;
  if (sheetNames.length === 0) {
    throw new Error('A planilha não possui nenhuma aba legível.');
  }

  // Locate VOICE and CHAT sheets by name first, then inspect headers or fall back to Tab 1 = VOICE, Tab 2 = CHAT
  const findByKeyword = (keyword: string, exclude?: string) =>
    sheetNames.find(
      (name) => name !== exclude && normalizeHeader(name).includes(keyword),
    );

  let voiceSheetName =
    findByKeyword('voice') ??
    findByKeyword('voz') ??
    findByKeyword('ligac') ??
    findByKeyword('chamad');
  let chatSheetName = findByKeyword('chat', voiceSheetName);

  if (!voiceSheetName && !chatSheetName && sheetNames.length === 1) {
    const detected = detectSingleSheetSegment(workbook.Sheets[sheetNames[0]]);
    if (detected === 'chat') {
      chatSheetName = sheetNames[0];
    } else {
      voiceSheetName = sheetNames[0];
    }
  } else {
    if (!voiceSheetName && sheetNames.length >= 1) {
      voiceSheetName = sheetNames[0] !== chatSheetName ? sheetNames[0] : undefined;
    }
    if (!chatSheetName && sheetNames.length >= 2) {
      chatSheetName = sheetNames.find((n) => n !== voiceSheetName);
    }
  }

  const allRecords: AttendanceRecord[] = [];
  const warnings: string[] = [];
  let voiceCount = 0;
  let chatCount = 0;
  let invalidDurationCount = 0;

  if (voiceSheetName && workbook.Sheets[voiceSheetName]) {
    const parsedVoice = parseSheetRows(workbook.Sheets[voiceSheetName], 'voice', voiceSheetName);
    for (const rec of parsedVoice.records) {
      allRecords.push(rec);
    }
    voiceCount = parsedVoice.records.length;
    for (const w of parsedVoice.warnings) {
      warnings.push(w);
    }
    invalidDurationCount += parsedVoice.invalidDurationCount;
  }

  if (chatSheetName && workbook.Sheets[chatSheetName]) {
    const parsedChat = parseSheetRows(workbook.Sheets[chatSheetName], 'chat', chatSheetName);
    for (const rec of parsedChat.records) {
      allRecords.push(rec);
    }
    chatCount = parsedChat.records.length;
    for (const w of parsedChat.warnings) {
      warnings.push(w);
    }
    invalidDurationCount += parsedChat.invalidDurationCount;
  }

  if (allRecords.length === 0) {
    throw new Error(
      'Nenhum registro válido foi encontrado. Verifique se as abas VOICE e CHAT possuem cabeçalhos compatíveis.',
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
  voiceRows: Record<string, string | number>[];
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

  const voiceRows: Record<string, string | number>[] = [];
  const chatRows: Record<string, string>[] = [];

  for (let i = 0; i < 240; i++) {
    const dateObj = pick(dates);
    const hour = pick(weightedHours);
    const min = Math.floor(rand() * 60);
    const sec = Math.floor(rand() * 60);
    const tmaFactor = tmaFactorByHour.get(hour) ?? 1;
    const baseDuration = 190 + rand() * 260;
    const durSec = Math.round(baseDuration * tmaFactor);
    const waitSec = Math.round(4 + rand() * 38 * tmaFactor);

    const startUtc = Date.UTC(dateObj.y, dateObj.m - 1, dateObj.d, hour, min, sec);
    const endUtc = startUtc + durSec * 1000;

    voiceRows.push({
      Número: formatPhone(),
      Atendente: pick(voiceAgents),
      'Data do inicio do atendimento': formatUtcAsBrDateTime(startUtc),
      'Data do Encerramento do atendimento': formatUtcAsBrDateTime(endUtc),
      'Duraçãodo Atend.': formatSecondsToClock(durSec),
      'Espera em Seg.': waitSec,
      'Fila de Atendimento': pick(voiceQueues),
      Desligamento: pick(disconnects),
      'Transf. Pesquisa': pick(surveyOptions),
      UniqueID: `1763${pad2(hour)}${String(1000 + i)}.${10 + (i % 89)}`,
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
      DESLIGAMENTO: pick(disconnects),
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
    {wch: 18},
    {wch: 22},
    {wch: 28},
    {wch: 32},
    {wch: 18},
    {wch: 16},
    {wch: 22},
    {wch: 18},
    {wch: 18},
    {wch: 22},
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

export function exportRecordsWorkbook(
  records: AttendanceRecord[],
  fileName = 'relatorio_tma_filtrado.xlsx',
): void {
  const wb = XLSX.utils.book_new();
  const voiceRecords = records
    .filter((r) => r.segment === 'voice')
    .map((r) => ({
      Número: r.customerNumber,
      Atendente: r.agent,
      'Data do inicio do atendimento': `${r.attendanceDateDisplay} ${r.entryTimeFormatted}`,
      'Data do Encerramento do atendimento': r.closingDateDisplay,
      'Duração Calculada': r.durationFormatted,
      'Espera em Seg.': r.waitSeconds ?? '',
      'Fila de Atendimento': r.queue,
      Desligamento: r.disconnectReason,
      'Transf. Pesquisa': r.surveyTransfer ?? '',
      UniqueID: r.protocol,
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
      DESLIGAMENTO: r.disconnectReason,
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
