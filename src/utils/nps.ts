import * as XLSX from 'xlsx';
import type {
  NpsChatAgentMetric,
  NpsChatGroupMetric,
  NpsChatParsedWorkbook,
  NpsChatRecord,
  NpsChatSummary,
  NpsClassification,
  NpsVoiceAgentRecord,
  NpsVoiceParsedWorkbook,
  NpsVoiceSummary,
} from '../types/nps';
import {parseBrazilianDateTime} from './spreadsheet';

function normText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normNpsHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/%/g, ' pct ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface ExtractedTable {
  headers: string[];
  formattedRows: Record<string, unknown>[];
  rawRows: Record<string, unknown>[];
}

function extractSheetTable(
  sheet: XLSX.WorkSheet,
  headerHints: string[],
): ExtractedTable {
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

  if (fmtMatrix.length === 0) {
    return {headers: [], formattedRows: [], rawRows: []};
  }

  // Locate the real header row in the first 10 rows (handles title banners above table)
  let headerRowIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(10, fmtMatrix.length);
  for (let r = 0; r < maxScan; r++) {
    const row = fmtMatrix[r] ?? [];
    const normCells = row.map((c) => normNpsHeader(c)).filter(Boolean);
    if (normCells.length < 2) continue;
    let score = 0;
    for (const hint of headerHints) {
      if (normCells.some((c) => c === hint || c.includes(hint))) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = r;
    }
  }

  const rawHeaderCells = fmtMatrix[headerRowIdx] ?? [];
  const headers = rawHeaderCells.map((cell, idx) => {
    const text = String(cell ?? '').trim();
    return text || `Coluna_${idx + 1}`;
  });

  const formattedRows: Record<string, unknown>[] = [];
  const rawRows: Record<string, unknown>[] = [];

  for (let r = headerRowIdx + 1; r < fmtMatrix.length; r++) {
    const fmtCells = fmtMatrix[r] ?? [];
    const rawCells = rawMatrix[r] ?? fmtCells;
    const fmtObj: Record<string, unknown> = {};
    const rawObj: Record<string, unknown> = {};
    let hasValue = false;

    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      const fv = fmtCells[c] ?? '';
      const rv = rawCells[c] ?? '';
      fmtObj[key] = fv;
      rawObj[key] = rv;
      if (String(fv).trim() !== '' || String(rv).trim() !== '') {
        hasValue = true;
      }
    }
    if (hasValue) {
      formattedRows.push(fmtObj);
      rawRows.push(rawObj);
    }
  }

  return {headers, formattedRows, rawRows};
}

// ============================================================================
// NPS CHAT PARSER & ANALYTICS (Imagem 1)
// Colunas: Data, Protocolo, Cliente, Telefone, Atendente, Tronco, Canal, Nota, Classificação, Comentário
// ============================================================================

const CHAT_NPS_ALIASES = {
  date: ['data', 'data atendimento', 'data resposta', 'data pesquisa', 'data hora'],
  protocol: ['protocolo', 'numero protocolo', 'n protocolo', 'ticket', 'chamado'],
  clientName: ['cliente', 'nome cliente', 'nome do cliente', 'consumidor'],
  phone: ['telefone', 'celular', 'fone', 'contato', 'numero'],
  agent: ['atendente', 'operador', 'usuario', 'agente', 'colaborador'],
  trunk: ['tronco', 'fila', 'grupo', 'skill'],
  channel: ['canal', 'origem', 'plataforma', 'meio'],
  score: ['nota', 'pontuacao', 'score', 'avaliacao', 'nps'],
  classification: ['classificacao', 'categoria', 'perfil nps', 'tipo avaliacao'],
  comment: ['comentario', 'comentarios', 'observacao', 'feedback', 'relato'],
} as const;

type ChatNpsColKey = keyof typeof CHAT_NPS_ALIASES;

function buildChatHeaderMap(headers: string[]): Partial<Record<ChatNpsColKey, string>> {
  const map: Partial<Record<ChatNpsColKey, string>> = {};
  const used = new Set<string>();
  const normalized = headers.map((h) => ({raw: h, norm: normNpsHeader(h)}));

  (Object.keys(CHAT_NPS_ALIASES) as ChatNpsColKey[]).forEach((key) => {
    const aliases = CHAT_NPS_ALIASES[key];
    for (const alias of aliases) {
      const hit = normalized.find((h) => !used.has(h.raw) && h.norm === alias);
      if (hit) {
        map[key] = hit.raw;
        used.add(hit.raw);
        return;
      }
    }
    for (const alias of aliases) {
      const hit = normalized.find(
        (h) =>
          !used.has(h.raw) &&
          (h.norm.includes(alias) || (alias.length >= 4 && alias.includes(h.norm) && h.norm.length >= 4)),
      );
      if (hit) {
        map[key] = hit.raw;
        used.add(hit.raw);
        return;
      }
    }
  });

  return map;
}

function parseFlexibleNumber(raw: unknown, fmt: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  const s = String(fmt ?? raw ?? '')
    .replace(/%/g, '')
    .trim();
  if (!s || s === '-') return null;
  // Handle Brazilian number format (1.234,56 -> 1234.56 or 9,5 -> 9.5)
  const cleaned =
    s.includes(',') && s.includes('.')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(',', '.');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normalizeNpsClassification(
  rawClass: string,
  score: number | null,
  isScale5: boolean,
): NpsClassification {
  const norm = normText(rawClass);
  if (norm.includes('PROMOT')) return 'Promotor';
  if (norm.includes('NEUTR') || norm.includes('PASSIV')) return 'Neutro';
  if (norm.includes('DETRAT')) return 'Detrator';

  if (score === null) return 'Não classificado';
  if (isScale5) {
    if (score >= 5) return 'Promotor';
    if (score >= 4) return 'Neutro';
    return 'Detrator';
  }
  if (score >= 9) return 'Promotor';
  if (score >= 7) return 'Neutro';
  return 'Detrator';
}

function parseNpsChatSheet(
  sheet: XLSX.WorkSheet,
  fileName: string,
  sheetName: string,
): NpsChatParsedWorkbook {
  const {headers, formattedRows, rawRows} = extractSheetTable(sheet, [
    'protocolo',
    'cliente',
    'telefone',
    'atendente',
    'tronco',
    'canal',
    'nota',
    'classificacao',
    'comentario',
  ]);

  if (formattedRows.length === 0) {
    throw new Error(`A aba "${sheetName}" não possui linhas de avaliação.`);
  }

  const colMap = buildChatHeaderMap(headers);
  const warnings: string[] = [];

  if (!colMap.score && !colMap.classification) {
    throw new Error(
      `Não foi possível identificar as colunas "Nota" ou "Classificação" na aba "${sheetName}".`,
    );
  }
  if (!colMap.agent) {
    warnings.push(`Coluna "Atendente" não encontrada automaticamente na aba "${sheetName}".`);
  }

  // First pass to check if notes use a 0-5 scale (only if max score <= 5 and min >= 0)
  let maxScore = 0;
  for (let i = 0; i < formattedRows.length; i++) {
    if (!colMap.score) break;
    const val = parseFlexibleNumber(rawRows[i]?.[colMap.score], formattedRows[i]?.[colMap.score]);
    if (val !== null && val > maxScore) maxScore = val;
  }
  const isScale5 = maxScore > 0 && maxScore <= 5;

  const records: NpsChatRecord[] = [];

  for (let i = 0; i < formattedRows.length; i++) {
    const fmtRow = formattedRows[i];
    const rawRow = rawRows[i] ?? fmtRow;

    const get = (key: ChatNpsColKey): {fmt: unknown; raw: unknown} => {
      const col = colMap[key];
      if (!col) return {fmt: '', raw: ''};
      return {fmt: fmtRow[col], raw: rawRow[col]};
    };

    const dateVal = get('date');
    const protoVal = get('protocol');
    const clientVal = get('clientName');
    const phoneVal = get('phone');
    const agentVal = get('agent');
    const trunkVal = get('trunk');
    const channelVal = get('channel');
    const scoreVal = get('score');
    const classVal = get('classification');
    const commentVal = get('comment');

    const protocol = String(protoVal.fmt ?? '').trim();
    const clientName = String(clientVal.fmt ?? '').trim();
    const agent = String(agentVal.fmt ?? '').trim();
    const score = parseFlexibleNumber(scoreVal.raw, scoreVal.fmt);
    const rawClassification = String(classVal.fmt ?? '').trim();

    // Skip footer/total rows
    const normAgent = normText(agent);
    if (normAgent === 'TOTAL' || normAgent === 'TOTAL GERAL' || normAgent === 'MEDIA') {
      continue;
    }
    if (!protocol && !clientName && !agent && score === null && !rawClassification) {
      continue;
    }

    const parsedDate = parseBrazilianDateTime(dateVal.raw, dateVal.fmt);
    const classification = normalizeNpsClassification(rawClassification, score, isScale5);

    records.push({
      id: `nps-chat-${i + 1}-${protocol || i}`,
      rowNumber: i + 2,
      dateIso: parsedDate ? parsedDate.isoDate : 'Sem data',
      dateDisplay: parsedDate
        ? parsedDate.dateTimeDisplay
        : String(dateVal.fmt ?? '').trim() || '-',
      protocol: protocol || '-',
      clientName: clientName || '-',
      phone: String(phoneVal.fmt ?? '').trim() || '-',
      agent: agent || 'Não informado',
      trunk: String(trunkVal.fmt ?? '').trim() || 'Não informado',
      channel: String(channelVal.fmt ?? '').trim() || 'Chat',
      score,
      classification,
      rawClassification,
      comment: String(commentVal.fmt ?? '').trim(),
    });
  }

  if (records.length === 0) {
    throw new Error('Nenhum registro de NPS Chat encontrado na planilha.');
  }

  return {
    fileName,
    sheetName,
    records,
    warnings,
    isSample: false,
  };
}

// ============================================================================
// NPS VOICE PARSER & ANALYTICS (Imagem 1 - OPERAÇÃO / CAERN)
// Colunas: Código, Atendente,
//   P1 (OPERAÇÃO): P1 - Qtd. Respostas, P1 - Sim (DETRATORA) (Qtd), P1 - Sim (%), P1 - Não (PROMOTORA) (Qtd), P1 - Não (%)
//   P2 (CAERN):    P2 - Qtd. Respostas, P2 - Sim (DETRATORA) (Qtd), P2 - Sim (%), P2 - Não (PROMOTORA) (Qtd), P2 - Não (%)
// ============================================================================

const VOICE_NPS_ALIASES = {
  code: ['codigo', 'cod', 'matricula'],
  agent: ['atendente', 'operador', 'usuario', 'agente', 'colaborador'],
  p1Total: ['p1 qtd respostas', 'p1 qtd', 'p1 respostas', 'p1 total respostas', 'p1 total'],
  p1YesCount: [
    'p1 sim detratora qtd',
    'p1 sim qtd',
    'p1 sim quantidade',
    'p1 detratora qtd',
    'p1 sim detratora',
  ],
  p1YesPercent: ['p1 sim pct', 'p1 sim detratora pct', 'p1 sim percentual', 'p1 detratora pct'],
  p1NoCount: [
    'p1 nao promotora qtd',
    'p1 nao qtd',
    'p1 nao quantidade',
    'p1 promotora qtd',
    'p1 nao promotora',
  ],
  p1NoPercent: ['p1 nao pct', 'p1 nao promotora pct', 'p1 nao percentual', 'p1 promotora pct'],
  p2Total: ['p2 qtd respostas', 'p2 qtd', 'p2 respostas', 'p2 total respostas', 'p2 total'],
  p2YesCount: [
    'p2 sim detratora qtd',
    'p2 sim qtd',
    'p2 sim quantidade',
    'p2 detratora qtd',
    'p2 sim detratora',
  ],
  p2YesPercent: ['p2 sim pct', 'p2 sim detratora pct', 'p2 sim percentual', 'p2 detratora pct'],
  p2NoCount: [
    'p2 nao promotora qtd',
    'p2 nao qtd',
    'p2 nao quantidade',
    'p2 promotora qtd',
    'p2 nao promotora',
  ],
  p2NoPercent: ['p2 nao pct', 'p2 nao promotora pct', 'p2 nao percentual', 'p2 promotora pct'],
} as const;

type VoiceNpsColKey = keyof typeof VOICE_NPS_ALIASES;

function matchVoiceHeaderTokenFallback(
  key: VoiceNpsColKey,
  normHeader: string,
): boolean {
  const tokens = normHeader.split(' ').filter(Boolean);
  const has = (t: string) => tokens.includes(t);
  const isPct = has('pct') || has('percentual');
  const isQtd = has('qtd') || has('quantidade');

  if (key === 'p1Total') return has('p1') && (has('respostas') || (isQtd && !has('sim') && !has('nao') && !has('detratora') && !has('promotora')));
  if (key === 'p2Total') return has('p2') && (has('respostas') || (isQtd && !has('sim') && !has('nao') && !has('detratora') && !has('promotora')));

  if (key === 'p1YesCount') return has('p1') && (has('sim') || has('detratora')) && !isPct;
  if (key === 'p1YesPercent') return has('p1') && (has('sim') || has('detratora')) && isPct;
  if (key === 'p1NoCount') return has('p1') && (has('nao') || has('promotora')) && !isPct;
  if (key === 'p1NoPercent') return has('p1') && (has('nao') || has('promotora')) && isPct;

  if (key === 'p2YesCount') return has('p2') && (has('sim') || has('detratora')) && !isPct;
  if (key === 'p2YesPercent') return has('p2') && (has('sim') || has('detratora')) && isPct;
  if (key === 'p2NoCount') return has('p2') && (has('nao') || has('promotora')) && !isPct;
  if (key === 'p2NoPercent') return has('p2') && (has('nao') || has('promotora')) && isPct;

  return false;
}

function buildVoiceHeaderMap(headers: string[]): Partial<Record<VoiceNpsColKey, string>> {
  const map: Partial<Record<VoiceNpsColKey, string>> = {};
  const used = new Set<string>();
  const normalized = headers.map((h) => ({raw: h, norm: normNpsHeader(h)}));

  (Object.keys(VOICE_NPS_ALIASES) as VoiceNpsColKey[]).forEach((key) => {
    const aliases = VOICE_NPS_ALIASES[key];
    for (const alias of aliases) {
      const hit = normalized.find((h) => !used.has(h.raw) && h.norm === alias);
      if (hit) {
        map[key] = hit.raw;
        used.add(hit.raw);
        return;
      }
    }
    for (const alias of aliases) {
      const hit = normalized.find(
        (h) =>
          !used.has(h.raw) &&
          (h.norm.includes(alias) || (alias.length >= 6 && alias.includes(h.norm) && h.norm.length >= 5)),
      );
      if (hit) {
        map[key] = hit.raw;
        used.add(hit.raw);
        return;
      }
    }
    const tokenHit = normalized.find(
      (h) => !used.has(h.raw) && matchVoiceHeaderTokenFallback(key, h.norm),
    );
    if (tokenHit) {
      map[key] = tokenHit.raw;
      used.add(tokenHit.raw);
    }
  });

  return map;
}

function parsePercentCell(raw: unknown, fmt: unknown): number {
  const fmtStr = String(fmt ?? '').trim();
  if (fmtStr.includes('%')) {
    const parsedFmt = parseFlexibleNumber(undefined, fmtStr);
    if (parsedFmt !== null) return parsedFmt;
  }
  const rawNum = parseFlexibleNumber(raw, fmt);
  if (rawNum === null) return 0;
  // Excel percentage cells are stored as 0..1 decimals (e.g., 0.875 for 87.5%)
  if (typeof raw === 'number' && raw >= 0 && raw <= 1 && fmtStr.includes('%')) {
    return raw * 100;
  }
  if (typeof raw === 'number' && raw > 0 && raw < 1) {
    return raw * 100;
  }
  return rawNum;
}

function parseNpsVoiceSheet(
  sheet: XLSX.WorkSheet,
  fileName: string,
  sheetName: string,
): NpsVoiceParsedWorkbook {
  const {headers, formattedRows, rawRows} = extractSheetTable(sheet, [
    'codigo',
    'atendente',
    'p1 qtd respostas',
    'p1 sim',
    'p1 nao',
    'detratora',
    'promotora',
    'p2 qtd respostas',
    'p2 sim',
    'p2 nao',
  ]);

  if (formattedRows.length === 0) {
    throw new Error(`A aba "${sheetName}" está vazia.`);
  }

  const colMap = buildVoiceHeaderMap(headers);
  const warnings: string[] = [];

  if (!colMap.agent) {
    throw new Error(`Coluna "Atendente" não encontrada na aba "${sheetName}".`);
  }
  if (!colMap.p1Total && !colMap.p2Total && !colMap.p1YesCount && !colMap.p2YesCount) {
    throw new Error(
      `Colunas de pesquisa P1 / P2 não encontradas na aba "${sheetName}". Verifique o modelo do Voice.`,
    );
  }

  const records: NpsVoiceAgentRecord[] = [];

  for (let i = 0; i < formattedRows.length; i++) {
    const fmtRow = formattedRows[i];
    const rawRow = rawRows[i] ?? fmtRow;

    const get = (key: VoiceNpsColKey): {fmt: unknown; raw: unknown} => {
      const col = colMap[key];
      if (!col) return {fmt: '', raw: ''};
      return {fmt: fmtRow[col], raw: rawRow[col]};
    };

    const code = String(get('code').fmt ?? '').trim();
    const agent = String(get('agent').fmt ?? '').trim();
    const normAgent = normText(agent);
    if (
      !agent ||
      normAgent === 'TOTAL' ||
      normAgent === 'TOTAL GERAL' ||
      normAgent === 'GERAL' ||
      normAgent === 'MEDIA' ||
      normAgent === 'CONSOLIDADO'
    ) {
      continue;
    }

    const p1YesCount = Math.max(0, Math.round(parseFlexibleNumber(get('p1YesCount').raw, get('p1YesCount').fmt) ?? 0));
    const p1NoCount = Math.max(0, Math.round(parseFlexibleNumber(get('p1NoCount').raw, get('p1NoCount').fmt) ?? 0));
    const p1TotalRaw = parseFlexibleNumber(get('p1Total').raw, get('p1Total').fmt);
    const p1Total =
      p1TotalRaw !== null && p1TotalRaw > 0
        ? Math.round(p1TotalRaw)
        : p1YesCount + p1NoCount;

    const p2YesCount = Math.max(0, Math.round(parseFlexibleNumber(get('p2YesCount').raw, get('p2YesCount').fmt) ?? 0));
    const p2NoCount = Math.max(0, Math.round(parseFlexibleNumber(get('p2NoCount').raw, get('p2NoCount').fmt) ?? 0));
    const p2TotalRaw = parseFlexibleNumber(get('p2Total').raw, get('p2Total').fmt);
    const p2Total =
      p2TotalRaw !== null && p2TotalRaw > 0
        ? Math.round(p2TotalRaw)
        : p2YesCount + p2NoCount;

    const p1YesPercent =
      p1Total > 0
        ? (p1YesCount / p1Total) * 100
        : parsePercentCell(get('p1YesPercent').raw, get('p1YesPercent').fmt);
    const p1NoPercent =
      p1Total > 0
        ? (p1NoCount / p1Total) * 100
        : parsePercentCell(get('p1NoPercent').raw, get('p1NoPercent').fmt);

    const p2YesPercent =
      p2Total > 0
        ? (p2YesCount / p2Total) * 100
        : parsePercentCell(get('p2YesPercent').raw, get('p2YesPercent').fmt);
    const p2NoPercent =
      p2Total > 0
        ? (p2NoCount / p2Total) * 100
        : parsePercentCell(get('p2NoPercent').raw, get('p2NoPercent').fmt);

    const totalResponses = p1Total + p2Total;
    // Não = PROMOTORA, Sim = DETRATORA
    const combinedAvgApprovalPercent =
      totalResponses > 0 ? ((p1NoCount + p2NoCount) / totalResponses) * 100 : 0;

    records.push({
      id: `nps-voice-${i + 1}-${code || agent}`,
      rowNumber: i + 2,
      code,
      agent,
      p1Total,
      p1YesCount,
      p1YesPercent,
      p1NoCount,
      p1NoPercent,
      p2Total,
      p2YesCount,
      p2YesPercent,
      p2NoCount,
      p2NoPercent,
      combinedAvgApprovalPercent,
      totalResponses,
    });
  }

  if (records.length === 0) {
    throw new Error('Nenhum atendente encontrado na planilha de NPS Voice.');
  }

  return {
    fileName,
    sheetName,
    records,
    warnings,
    isSample: false,
  };
}

// ============================================================================
// PUBLIC FILE READERS (Unified 2-sheet Chat + Voice workbook or single-sheet)
// ============================================================================

function detectSheetKind(sheet: XLSX.WorkSheet, sheetName?: string): 'chat' | 'voice' | null {
  const {headers} = extractSheetTable(sheet, [
    'data',
    'protocolo',
    'cliente',
    'telefone',
    'tronco',
    'canal',
    'nota',
    'classificacao',
    'comentario',
    'codigo',
    'atendente',
    'p1 qtd respostas',
    'p1 sim',
    'p1 nao',
    'detratora',
    'promotora',
    'p2 qtd respostas',
    'p2 sim',
    'p2 nao',
  ]);
  const joined = headers.map((h) => normNpsHeader(h)).join(' | ');
  if (
    joined.includes('p1 ') ||
    joined.includes('p2 ') ||
    joined.includes('detratora') ||
    joined.includes('promotora') ||
    joined.includes('sim pct') ||
    joined.includes('qtd respostas')
  ) {
    return 'voice';
  }
  if (
    joined.includes('nota') ||
    joined.includes('classificacao') ||
    joined.includes('tronco') ||
    joined.includes('protocolo') ||
    joined.includes('comentario')
  ) {
    return 'chat';
  }

  if (sheetName) {
    const normName = normNpsHeader(sheetName);
    if (normName.includes('voice') || normName.includes('voz')) return 'voice';
    if (normName.includes('chat')) return 'chat';
  }
  return null;
}

export interface UnifiedNpsParseResult {
  chat?: NpsChatParsedWorkbook;
  voice?: NpsVoiceParsedWorkbook;
  warnings: string[];
}

export async function parseNpsWorkbookFile(file: File): Promise<UnifiedNpsParseResult> {
  const buffer = await file.arrayBuffer();
  let workbook: XLSX.WorkBook;
  if (file.name.toLowerCase().endsWith('.csv')) {
    let text: string;
    try {
      text = new TextDecoder('utf-8', {fatal: true}).decode(buffer);
    } catch {
      text = new TextDecoder('iso-8859-1').decode(buffer);
    }
    text = text.replace(/^\uFEFF/, '');
    workbook = XLSX.read(text, {type: 'string', cellDates: false});
  } else {
    workbook = XLSX.read(buffer, {type: 'array', cellDates: false});
  }
  if (workbook.SheetNames.length === 0) {
    throw new Error('A planilha não possui abas legíveis.');
  }

  let chatSheetName: string | null = null;
  let voiceSheetName: string | null = null;

  for (const name of workbook.SheetNames) {
    const kind = detectSheetKind(workbook.Sheets[name], name);
    if (kind === 'chat' && !chatSheetName) chatSheetName = name;
    if (kind === 'voice' && !voiceSheetName) voiceSheetName = name;
  }

  // Secondary fallback by sheet name
  if (!chatSheetName) {
    const byName = workbook.SheetNames.find(
      (n) => n !== voiceSheetName && normNpsHeader(n).includes('chat'),
    );
    if (byName) chatSheetName = byName;
  }
  if (!voiceSheetName) {
    const byName = workbook.SheetNames.find(
      (n) =>
        n !== chatSheetName &&
        (normNpsHeader(n).includes('voice') || normNpsHeader(n).includes('voz')),
    );
    if (byName) voiceSheetName = byName;
  }

  if (!chatSheetName && !voiceSheetName) {
    throw new Error(
      'Não foi possível identificar abas de NPS Chat ou NPS Voice na planilha. Verifique se as abas possuem as colunas esperadas.',
    );
  }

  const warnings: string[] = [];
  let chat: NpsChatParsedWorkbook | undefined;
  let voice: NpsVoiceParsedWorkbook | undefined;

  if (chatSheetName) {
    try {
      chat = parseNpsChatSheet(workbook.Sheets[chatSheetName], file.name, chatSheetName);
    } catch (err) {
      warnings.push(
        err instanceof Error ? err.message : `Erro ao ler aba Chat "${chatSheetName}".`,
      );
    }
  }

  if (voiceSheetName) {
    try {
      voice = parseNpsVoiceSheet(workbook.Sheets[voiceSheetName], file.name, voiceSheetName);
    } catch (err) {
      warnings.push(
        err instanceof Error ? err.message : `Erro ao ler aba Voice "${voiceSheetName}".`,
      );
    }
  }

  if (!chat && !voice) {
    throw new Error(
      warnings[0] ?? 'Nenhuma avaliação válida de NPS Chat ou NPS Voice encontrada na planilha.',
    );
  }

  return {chat, voice, warnings};
}

export async function parseNpsChatFile(
  file: File,
): Promise<{chat?: NpsChatParsedWorkbook; voice?: NpsVoiceParsedWorkbook}> {
  return parseNpsWorkbookFile(file);
}

export async function parseNpsVoiceFile(
  file: File,
): Promise<{chat?: NpsChatParsedWorkbook; voice?: NpsVoiceParsedWorkbook}> {
  return parseNpsWorkbookFile(file);
}

// ============================================================================
// AGGREGATIONS
// ============================================================================

export function computeNpsChatSummary(records: NpsChatRecord[]): NpsChatSummary {
  const totalCount = records.length;
  let promotersCount = 0;
  let neutralsCount = 0;
  let detractorsCount = 0;
  let scoreSum = 0;
  let scoreCount = 0;
  let commentsCount = 0;

  for (const r of records) {
    if (r.classification === 'Promotor') promotersCount++;
    else if (r.classification === 'Neutro') neutralsCount++;
    else if (r.classification === 'Detrator') detractorsCount++;

    if (r.score !== null && Number.isFinite(r.score)) {
      scoreSum += r.score;
      scoreCount++;
    }
    if (r.comment.trim().length > 0) commentsCount++;
  }

  const classifiedCount = promotersCount + neutralsCount + detractorsCount;
  const promotersPct = classifiedCount > 0 ? (promotersCount / classifiedCount) * 100 : 0;
  const neutralsPct = classifiedCount > 0 ? (neutralsCount / classifiedCount) * 100 : 0;
  const detractorsPct = classifiedCount > 0 ? (detractorsCount / classifiedCount) * 100 : 0;
  const npsScore = classifiedCount > 0 ? promotersPct - detractorsPct : 0;

  return {
    totalCount,
    classifiedCount,
    promotersCount,
    neutralsCount,
    detractorsCount,
    promotersPct,
    neutralsPct,
    detractorsPct,
    npsScore,
    avgScore: scoreCount > 0 ? scoreSum / scoreCount : null,
    commentsCount,
  };
}

export function computeNpsChatAgentMetrics(records: NpsChatRecord[]): NpsChatAgentMetric[] {
  const byAgent = new Map<string, NpsChatRecord[]>();
  for (const r of records) {
    const key = r.agent || 'Não informado';
    const arr = byAgent.get(key) ?? [];
    arr.push(r);
    byAgent.set(key, arr);
  }

  return Array.from(byAgent.entries())
    .map(([agent, list]) => {
      const s = computeNpsChatSummary(list);
      return {
        agent,
        totalCount: s.totalCount,
        promotersCount: s.promotersCount,
        neutralsCount: s.neutralsCount,
        detractorsCount: s.detractorsCount,
        npsScore: s.npsScore,
        avgScore: s.avgScore,
        commentsCount: s.commentsCount,
      };
    })
    .sort((a, b) => b.totalCount - a.totalCount || b.npsScore - a.npsScore);
}

export function computeNpsChatGroupMetrics(
  records: NpsChatRecord[],
  keyFn: (r: NpsChatRecord) => string,
): NpsChatGroupMetric[] {
  const byGroup = new Map<string, NpsChatRecord[]>();
  for (const r of records) {
    const key = keyFn(r) || 'Não informado';
    const arr = byGroup.get(key) ?? [];
    arr.push(r);
    byGroup.set(key, arr);
  }

  return Array.from(byGroup.entries())
    .map(([name, list]) => {
      const s = computeNpsChatSummary(list);
      return {
        name,
        totalCount: s.totalCount,
        promotersCount: s.promotersCount,
        neutralsCount: s.neutralsCount,
        detractorsCount: s.detractorsCount,
        npsScore: s.npsScore,
        avgScore: s.avgScore,
      };
    })
    .sort((a, b) => b.totalCount - a.totalCount);
}

export function computeNpsVoiceSummary(records: NpsVoiceAgentRecord[]): NpsVoiceSummary {
  let p1TotalResponses = 0;
  let p1YesCount = 0;
  let p1NoCount = 0;
  let p2TotalResponses = 0;
  let p2YesCount = 0;
  let p2NoCount = 0;

  for (const r of records) {
    p1TotalResponses += r.p1Total;
    p1YesCount += r.p1YesCount;
    p1NoCount += r.p1NoCount;
    p2TotalResponses += r.p2Total;
    p2YesCount += r.p2YesCount;
    p2NoCount += r.p2NoCount;
  }

  const p1YesPercent = p1TotalResponses > 0 ? (p1YesCount / p1TotalResponses) * 100 : 0;
  const p1NoPercent = p1TotalResponses > 0 ? (p1NoCount / p1TotalResponses) * 100 : 0;
  const p2YesPercent = p2TotalResponses > 0 ? (p2YesCount / p2TotalResponses) * 100 : 0;
  const p2NoPercent = p2TotalResponses > 0 ? (p2NoCount / p2TotalResponses) * 100 : 0;
  const totalAll = p1TotalResponses + p2TotalResponses;
  // Não = PROMOTORA, Sim = DETRATORA
  const combinedApprovalPercent = totalAll > 0 ? ((p1NoCount + p2NoCount) / totalAll) * 100 : 0;

  return {
    agentsCount: records.length,
    p1TotalResponses,
    p1YesCount,
    p1NoCount,
    p1YesPercent,
    p1NoPercent,
    p2TotalResponses,
    p2YesCount,
    p2NoCount,
    p2YesPercent,
    p2NoPercent,
    combinedApprovalPercent,
  };
}

// ============================================================================
// SAMPLE DATA, TEMPLATES & EXPORTS
// ============================================================================

function buildSampleNpsChatRows(): Record<string, string | number>[] {
  return [
    {
      Data: '24/11/2026 09:20:00',
      Protocolo: '20260088101',
      Cliente: 'MARIA APARECIDA SILVA',
      Telefone: '84998123344',
      Atendente: 'Carlos Eduardo',
      Tronco: 'Atendimento Geral',
      Canal: 'WhatsApp',
      Nota: 10,
      Classificação: 'Promotor',
      Comentário: 'Atendimento rápido, recebi a segunda via na hora.',
    },
    {
      Data: '24/11/2026 09:50:00',
      Protocolo: '20260088102',
      Cliente: 'JOSE CARLOS MEDEIROS',
      Telefone: '84991045521',
      Atendente: 'Ana Paula',
      Tronco: 'Falta de Água',
      Canal: 'WhatsApp',
      Nota: 5,
      Classificação: 'Detrator',
      Comentário: 'Já é o segundo dia sem água na rua e ainda sem previsão.',
    },
    {
      Data: '24/11/2026 10:18:00',
      Protocolo: '20260088103',
      Cliente: 'FRANCISCO DANTAS',
      Telefone: '84987651122',
      Atendente: 'Marcos Vinicius',
      Tronco: '2ª Via / Faturas',
      Canal: 'Webchat',
      Nota: 8,
      Classificação: 'Neutro',
      Comentário: 'Consegui resolver, mas demorou um pouco na fila.',
    },
    {
      Data: '24/11/2026 11:05:00',
      Protocolo: '20260088104',
      Cliente: 'ANA BEATRIZ LIMA',
      Telefone: '84988211090',
      Atendente: 'Carlos Eduardo',
      Tronco: 'Vazamentos',
      Canal: 'WhatsApp',
      Nota: 9,
      Classificação: 'Promotor',
      Comentário: 'Operador muito educado e explicou o prazo corretamente.',
    },
    {
      Data: '25/11/2026 09:12:00',
      Protocolo: '20260088105',
      Cliente: 'CARLA FERREIRA',
      Telefone: '84999447788',
      Atendente: 'Fernanda Lima',
      Tronco: 'Vazamentos',
      Canal: 'WhatsApp',
      Nota: 10,
      Classificação: 'Promotor',
      Comentário: 'Excelente suporte!',
    },
    {
      Data: '25/11/2026 10:34:00',
      Protocolo: '20260088106',
      Cliente: 'LUCAS NASCIMENTO',
      Telefone: '84994501200',
      Atendente: 'Fernanda Lima',
      Tronco: 'Esgoto',
      Canal: 'Webchat',
      Nota: 10,
      Classificação: 'Promotor',
      Comentário: '',
    },
    {
      Data: '25/11/2026 11:45:00',
      Protocolo: '20260088107',
      Cliente: 'SANDRA OLIVEIRA',
      Telefone: '84996334411',
      Atendente: 'Marcos Vinicius',
      Tronco: 'Falta de Água',
      Canal: 'WhatsApp',
      Nota: 4,
      Classificação: 'Detrator',
      Comentário: 'Encerraram antes de responder minha dúvida sobre o prazo.',
    },
    {
      Data: '25/11/2026 14:22:00',
      Protocolo: '20260088108',
      Cliente: 'ROBERTO ALVES',
      Telefone: '84996128833',
      Atendente: 'Ana Paula',
      Tronco: 'Reiteração',
      Canal: 'WhatsApp',
      Nota: 9,
      Classificação: 'Promotor',
      Comentário: 'Reiteração registrada rapidamente.',
    },
  ];
}

function buildSampleNpsVoiceRows(): Record<string, string | number>[] {
  const raw = [
    {code: '101', agent: 'Carlos Eduardo', p1Total: 142, p1Yes: 8, p2Total: 138, p2Yes: 19},
    {code: '102', agent: 'Ana Paula', p1Total: 128, p1Yes: 11, p2Total: 121, p2Yes: 22},
    {code: '103', agent: 'Fernanda Lima', p1Total: 156, p1Yes: 5, p2Total: 150, p2Yes: 14},
    {code: '104', agent: 'Marcos Vinicius', p1Total: 114, p1Yes: 14, p2Total: 108, p2Yes: 27},
    {code: '105', agent: 'Juliana Mendes', p1Total: 135, p1Yes: 7, p2Total: 130, p2Yes: 18},
  ];
  return raw.map((r) => {
    const p1No = r.p1Total - r.p1Yes;
    const p2No = r.p2Total - r.p2Yes;
    return {
      Código: r.code,
      Atendente: r.agent,
      'P1 - Qtd. Respostas': r.p1Total,
      'P1 - Sim (DETRATORA) (Qtd)': r.p1Yes,
      'P1 - Sim (%)': `${((r.p1Yes / r.p1Total) * 100).toFixed(2).replace('.', ',')}%`,
      'P1 - Não (PROMOTORA) (Qtd)': p1No,
      'P1 - Não (%)': `${((p1No / r.p1Total) * 100).toFixed(2).replace('.', ',')}%`,
      'P2 - Qtd. Respostas': r.p2Total,
      'P2 - Sim (DETRATORA) (Qtd)': r.p2Yes,
      'P2 - Sim (%)': `${((r.p2Yes / r.p2Total) * 100).toFixed(2).replace('.', ',')}%`,
      'P2 - Não (PROMOTORA) (Qtd)': p2No,
      'P2 - Não (%)': `${((p2No / r.p2Total) * 100).toFixed(2).replace('.', ',')}%`,
    };
  });
}

export function generateSampleNpsChatWorkbook(): NpsChatParsedWorkbook {
  const rows = buildSampleNpsChatRows();
  const records: NpsChatRecord[] = rows.map((row, idx) => {
    const parsedDate = parseBrazilianDateTime(row.Data, row.Data);
    const score = typeof row.Nota === 'number' ? row.Nota : null;
    const rawClassification = String(row['Classificação'] ?? '');
    return {
      id: `sample-nps-chat-${idx + 1}`,
      rowNumber: idx + 2,
      dateIso: parsedDate ? parsedDate.isoDate : 'Sem data',
      dateDisplay: parsedDate ? parsedDate.dateTimeDisplay : String(row.Data),
      protocol: String(row.Protocolo),
      clientName: String(row.Cliente),
      phone: String(row.Telefone),
      agent: String(row.Atendente),
      trunk: String(row.Tronco),
      channel: String(row.Canal),
      score,
      classification: normalizeNpsClassification(rawClassification, score, false),
      rawClassification,
      comment: String(row['Comentário'] ?? ''),
    };
  });

  return {
    fileName: 'exemplo_nps_chat.xlsx',
    sheetName: 'NPS_Chat',
    records,
    warnings: [],
    isSample: true,
  };
}

export function generateSampleNpsVoiceWorkbook(): NpsVoiceParsedWorkbook {
  const rows = buildSampleNpsVoiceRows();
  const records: NpsVoiceAgentRecord[] = rows.map((row, idx) => {
    const p1Total = Number(row['P1 - Qtd. Respostas']);
    const p1YesCount = Number(row['P1 - Sim (DETRATORA) (Qtd)']);
    const p1NoCount = Number(row['P1 - Não (PROMOTORA) (Qtd)']);
    const p2Total = Number(row['P2 - Qtd. Respostas']);
    const p2YesCount = Number(row['P2 - Sim (DETRATORA) (Qtd)']);
    const p2NoCount = Number(row['P2 - Não (PROMOTORA) (Qtd)']);
    const totalResponses = p1Total + p2Total;
    return {
      id: `sample-nps-voice-${idx + 1}`,
      rowNumber: idx + 2,
      code: String(row.Código ?? ''),
      agent: String(row.Atendente),
      p1Total,
      p1YesCount,
      p1YesPercent: p1Total > 0 ? (p1YesCount / p1Total) * 100 : 0,
      p1NoCount,
      p1NoPercent: p1Total > 0 ? (p1NoCount / p1Total) * 100 : 0,
      p2Total,
      p2YesCount,
      p2YesPercent: p2Total > 0 ? (p2YesCount / p2Total) * 100 : 0,
      p2NoCount,
      p2NoPercent: p2Total > 0 ? (p2NoCount / p2Total) * 100 : 0,
      combinedAvgApprovalPercent:
        totalResponses > 0 ? ((p1NoCount + p2NoCount) / totalResponses) * 100 : 0,
      totalResponses,
    };
  });

  return {
    fileName: 'exemplo_nps_voice.xlsx',
    sheetName: 'NPS_Voice',
    records,
    warnings: [],
    isSample: true,
  };
}

export function downloadNpsCombinedTemplateWorkbook(): void {
  const wb = XLSX.utils.book_new();

  const chatSheet = XLSX.utils.json_to_sheet(buildSampleNpsChatRows());
  chatSheet['!cols'] = [
    {wch: 20},
    {wch: 16},
    {wch: 26},
    {wch: 16},
    {wch: 20},
    {wch: 20},
    {wch: 14},
    {wch: 10},
    {wch: 16},
    {wch: 46},
  ];
  XLSX.utils.book_append_sheet(wb, chatSheet, 'NPS Chat');

  const voiceSheet = XLSX.utils.json_to_sheet(buildSampleNpsVoiceRows());
  voiceSheet['!cols'] = [
    {wch: 10},
    {wch: 26},
    {wch: 18},
    {wch: 24},
    {wch: 14},
    {wch: 25},
    {wch: 14},
    {wch: 18},
    {wch: 24},
    {wch: 14},
    {wch: 25},
    {wch: 14},
  ];
  XLSX.utils.book_append_sheet(wb, voiceSheet, 'NPS Voice');

  XLSX.writeFile(wb, 'modelo_nps_chat_voice.xlsx');
}

export function downloadNpsChatTemplateWorkbook(): void {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(buildSampleNpsChatRows());
  ws['!cols'] = [
    {wch: 20},
    {wch: 16},
    {wch: 26},
    {wch: 16},
    {wch: 20},
    {wch: 20},
    {wch: 14},
    {wch: 10},
    {wch: 16},
    {wch: 46},
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'NPS_Chat');
  XLSX.writeFile(wb, 'modelo_nps_chat.xlsx');
}

export function downloadNpsVoiceTemplateWorkbook(): void {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(buildSampleNpsVoiceRows());
  ws['!cols'] = [
    {wch: 10},
    {wch: 26},
    {wch: 18},
    {wch: 24},
    {wch: 14},
    {wch: 25},
    {wch: 14},
    {wch: 18},
    {wch: 24},
    {wch: 14},
    {wch: 25},
    {wch: 14},
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'NPS_Voice');
  XLSX.writeFile(wb, 'modelo_nps_voice.xlsx');
}

export function exportNpsChatReport(
  records: NpsChatRecord[],
  summary: NpsChatSummary,
  agentMetrics: NpsChatAgentMetric[],
): void {
  const wb = XLSX.utils.book_new();

  const summarySheet = XLSX.utils.aoa_to_sheet([
    ['Indicador NPS Chat', 'Valor'],
    ['Score NPS (% Promotores - % Detratores)', summary.npsScore.toFixed(1)],
    ['Total de Avaliações', summary.totalCount],
    ['Promotores', `${summary.promotersCount} (${summary.promotersPct.toFixed(1)}%)`],
    ['Neutros', `${summary.neutralsCount} (${summary.neutralsPct.toFixed(1)}%)`],
    ['Detratores', `${summary.detractorsCount} (${summary.detractorsPct.toFixed(1)}%)`],
    ['Nota Média', summary.avgScore !== null ? summary.avgScore.toFixed(2) : '-'],
    ['Avaliações com Comentário', summary.commentsCount],
  ]);
  summarySheet['!cols'] = [{wch: 40}, {wch: 24}];

  const agentsSheet = XLSX.utils.aoa_to_sheet([
    ['Atendente', 'Avaliações', 'Promotores', 'Neutros', 'Detratores', 'NPS Score', 'Nota Média', 'Comentários'],
    ...agentMetrics.map((a) => [
      a.agent,
      a.totalCount,
      a.promotersCount,
      a.neutralsCount,
      a.detractorsCount,
      Number(a.npsScore.toFixed(1)),
      a.avgScore !== null ? Number(a.avgScore.toFixed(2)) : '-',
      a.commentsCount,
    ]),
  ]);
  agentsSheet['!cols'] = [
    {wch: 24},
    {wch: 12},
    {wch: 12},
    {wch: 10},
    {wch: 12},
    {wch: 12},
    {wch: 12},
    {wch: 14},
  ];

  const recordsSheet = XLSX.utils.json_to_sheet(
    records.map((r) => ({
      Data: r.dateDisplay,
      Protocolo: r.protocol,
      Cliente: r.clientName,
      Telefone: r.phone,
      Atendente: r.agent,
      Tronco: r.trunk,
      Canal: r.channel,
      Nota: r.score ?? '-',
      Classificação: r.classification,
      Comentário: r.comment,
    })),
  );
  recordsSheet['!cols'] = [
    {wch: 20},
    {wch: 16},
    {wch: 24},
    {wch: 16},
    {wch: 22},
    {wch: 20},
    {wch: 14},
    {wch: 10},
    {wch: 16},
    {wch: 48},
  ];

  XLSX.utils.book_append_sheet(wb, summarySheet, 'Resumo NPS Chat');
  XLSX.utils.book_append_sheet(wb, agentsSheet, 'NPS por Atendente');
  XLSX.utils.book_append_sheet(wb, recordsSheet, 'Avaliacoes Chat');

  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `relatorio_nps_chat_${stamp}.xlsx`);
}

export function exportNpsVoiceReport(
  records: NpsVoiceAgentRecord[],
  summary: NpsVoiceSummary,
): void {
  const wb = XLSX.utils.book_new();

  const summarySheet = XLSX.utils.aoa_to_sheet([
    ['Indicador NPS Voice (P1 OPERAÇÃO / P2 CAERN)', 'Valor'],
    ['Atendentes Avaliados', summary.agentsCount],
    ['P1 (OPERAÇÃO) · Qtd. Respostas', summary.p1TotalResponses],
    ['P1 (OPERAÇÃO) · Sim (DETRATORA)', `${summary.p1YesCount} (${summary.p1YesPercent.toFixed(2)}%)`],
    ['P1 (OPERAÇÃO) · Não (PROMOTORA)', `${summary.p1NoCount} (${summary.p1NoPercent.toFixed(2)}%)`],
    ['P2 (CAERN) · Qtd. Respostas', summary.p2TotalResponses],
    ['P2 (CAERN) · Sim (DETRATORA)', `${summary.p2YesCount} (${summary.p2YesPercent.toFixed(2)}%)`],
    ['P2 (CAERN) · Não (PROMOTORA)', `${summary.p2NoCount} (${summary.p2NoPercent.toFixed(2)}%)`],
    ['Promotora Consolidada (P1 + P2)', `${summary.combinedApprovalPercent.toFixed(2)}%`],
  ]);
  summarySheet['!cols'] = [{wch: 40}, {wch: 24}];

  const rowsSheet = XLSX.utils.json_to_sheet(
    records.map((r) => ({
      Código: r.code || '-',
      Atendente: r.agent,
      'P1 - Qtd. Respostas': r.p1Total,
      'P1 - Sim (DETRATORA) (Qtd)': r.p1YesCount,
      'P1 - Sim (%)': `${r.p1YesPercent.toFixed(2)}%`,
      'P1 - Não (PROMOTORA) (Qtd)': r.p1NoCount,
      'P1 - Não (%)': `${r.p1NoPercent.toFixed(2)}%`,
      'P2 - Qtd. Respostas': r.p2Total,
      'P2 - Sim (DETRATORA) (Qtd)': r.p2YesCount,
      'P2 - Sim (%)': `${r.p2YesPercent.toFixed(2)}%`,
      'P2 - Não (PROMOTORA) (Qtd)': r.p2NoCount,
      'P2 - Não (%)': `${r.p2NoPercent.toFixed(2)}%`,
      'Média Promotora (P1+P2)': `${r.combinedAvgApprovalPercent.toFixed(2)}%`,
    })),
  );
  rowsSheet['!cols'] = [
    {wch: 10},
    {wch: 26},
    {wch: 18},
    {wch: 24},
    {wch: 14},
    {wch: 25},
    {wch: 14},
    {wch: 18},
    {wch: 24},
    {wch: 14},
    {wch: 25},
    {wch: 14},
    {wch: 22},
  ];

  XLSX.utils.book_append_sheet(wb, summarySheet, 'Resumo NPS Voice');
  XLSX.utils.book_append_sheet(wb, rowsSheet, 'NPS Voice Atendentes');

  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `relatorio_nps_voice_${stamp}.xlsx`);
}

export function exportNpsCombinedReport(params: {
  chat?: {
    records: NpsChatRecord[];
    summary: NpsChatSummary;
    agentMetrics: NpsChatAgentMetric[];
  };
  voice?: {
    records: NpsVoiceAgentRecord[];
    summary: NpsVoiceSummary;
  };
}): void {
  const wb = XLSX.utils.book_new();

  if (params.chat) {
    const {records, summary, agentMetrics} = params.chat;
    const chatSummarySheet = XLSX.utils.aoa_to_sheet([
      ['Indicador NPS Chat', 'Valor'],
      ['Score NPS (% Promotores - % Detratores)', summary.npsScore.toFixed(1)],
      ['Total de Avaliações', summary.totalCount],
      ['Promotores', `${summary.promotersCount} (${summary.promotersPct.toFixed(1)}%)`],
      ['Neutros', `${summary.neutralsCount} (${summary.neutralsPct.toFixed(1)}%)`],
      ['Detratores', `${summary.detractorsCount} (${summary.detractorsPct.toFixed(1)}%)`],
      ['Nota Média', summary.avgScore !== null ? summary.avgScore.toFixed(2) : '-'],
      ['Avaliações com Comentário', summary.commentsCount],
    ]);
    chatSummarySheet['!cols'] = [{wch: 40}, {wch: 24}];
    XLSX.utils.book_append_sheet(wb, chatSummarySheet, 'Resumo NPS Chat');

    const chatAgentsSheet = XLSX.utils.aoa_to_sheet([
      ['Atendente', 'Avaliações', 'Promotores', 'Neutros', 'Detratores', 'NPS Score', 'Nota Média', 'Comentários'],
      ...agentMetrics.map((a) => [
        a.agent,
        a.totalCount,
        a.promotersCount,
        a.neutralsCount,
        a.detractorsCount,
        Number(a.npsScore.toFixed(1)),
        a.avgScore !== null ? Number(a.avgScore.toFixed(2)) : '-',
        a.commentsCount,
      ]),
    ]);
    chatAgentsSheet['!cols'] = [
      {wch: 24},
      {wch: 12},
      {wch: 12},
      {wch: 10},
      {wch: 12},
      {wch: 12},
      {wch: 12},
      {wch: 14},
    ];
    XLSX.utils.book_append_sheet(wb, chatAgentsSheet, 'Chat por Atendente');

    const chatRecordsSheet = XLSX.utils.json_to_sheet(
      records.map((r) => ({
        Data: r.dateDisplay,
        Protocolo: r.protocol,
        Cliente: r.clientName,
        Telefone: r.phone,
        Atendente: r.agent,
        Tronco: r.trunk,
        Canal: r.channel,
        Nota: r.score ?? '-',
        Classificação: r.classification,
        Comentário: r.comment,
      })),
    );
    chatRecordsSheet['!cols'] = [
      {wch: 20},
      {wch: 16},
      {wch: 24},
      {wch: 16},
      {wch: 22},
      {wch: 20},
      {wch: 14},
      {wch: 10},
      {wch: 16},
      {wch: 48},
    ];
    XLSX.utils.book_append_sheet(wb, chatRecordsSheet, 'Avaliacoes Chat');
  }

  if (params.voice) {
    const {records, summary} = params.voice;
    const voiceSummarySheet = XLSX.utils.aoa_to_sheet([
      ['Indicador NPS Voice (P1 OPERAÇÃO / P2 CAERN)', 'Valor'],
      ['Atendentes Avaliados', summary.agentsCount],
      ['P1 (OPERAÇÃO) · Qtd. Respostas', summary.p1TotalResponses],
      ['P1 (OPERAÇÃO) · Sim (DETRATORA)', `${summary.p1YesCount} (${summary.p1YesPercent.toFixed(2)}%)`],
      ['P1 (OPERAÇÃO) · Não (PROMOTORA)', `${summary.p1NoCount} (${summary.p1NoPercent.toFixed(2)}%)`],
      ['P2 (CAERN) · Qtd. Respostas', summary.p2TotalResponses],
      ['P2 (CAERN) · Sim (DETRATORA)', `${summary.p2YesCount} (${summary.p2YesPercent.toFixed(2)}%)`],
      ['P2 (CAERN) · Não (PROMOTORA)', `${summary.p2NoCount} (${summary.p2NoPercent.toFixed(2)}%)`],
      ['Promotora Consolidada (P1 + P2)', `${summary.combinedApprovalPercent.toFixed(2)}%`],
    ]);
    voiceSummarySheet['!cols'] = [{wch: 40}, {wch: 24}];
    XLSX.utils.book_append_sheet(wb, voiceSummarySheet, 'Resumo NPS Voice');

    const voiceRowsSheet = XLSX.utils.json_to_sheet(
      records.map((r) => ({
        Código: r.code || '-',
        Atendente: r.agent,
        'P1 - Qtd. Respostas': r.p1Total,
        'P1 - Sim (DETRATORA) (Qtd)': r.p1YesCount,
        'P1 - Sim (%)': `${r.p1YesPercent.toFixed(2)}%`,
        'P1 - Não (PROMOTORA) (Qtd)': r.p1NoCount,
        'P1 - Não (%)': `${r.p1NoPercent.toFixed(2)}%`,
        'P2 - Qtd. Respostas': r.p2Total,
        'P2 - Sim (DETRATORA) (Qtd)': r.p2YesCount,
        'P2 - Sim (%)': `${r.p2YesPercent.toFixed(2)}%`,
        'P2 - Não (PROMOTORA) (Qtd)': r.p2NoCount,
        'P2 - Não (%)': `${r.p2NoPercent.toFixed(2)}%`,
        'Média Promotora (P1+P2)': `${r.combinedAvgApprovalPercent.toFixed(2)}%`,
      })),
    );
    voiceRowsSheet['!cols'] = [
      {wch: 10},
      {wch: 26},
      {wch: 18},
      {wch: 24},
      {wch: 14},
      {wch: 25},
      {wch: 14},
      {wch: 18},
      {wch: 24},
      {wch: 14},
      {wch: 25},
      {wch: 14},
      {wch: 22},
    ];
    XLSX.utils.book_append_sheet(wb, voiceRowsSheet, 'NPS Voice Atendentes');
  }

  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `relatorio_nps_chat_voice_${stamp}.xlsx`);
}
