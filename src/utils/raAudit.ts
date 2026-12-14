import * as XLSX from 'xlsx';
import {
  cloneDefaultRaScripts,
  normalizeRaSpecText,
  RA_SCRIPT_PARAMETERS,
} from '../data/raScripts';
import type {AttendanceRecord} from '../types/operations';
import type {
  RaAuditIssue,
  RaMotiveMetric,
  RaParsedWorkbook,
  RaRecord,
  RaScriptParameter,
  RaTmaCrossAnalysis,
  RaTmaCrossMetric,
} from '../types/ra';
import {avgDuration} from './analytics';
import {parseBrazilianDateTime} from './spreadsheet';

function normText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const RA_COLUMN_ALIASES = {
  observation: [
    'observacao',
    'observacoes',
    'obs',
    'descricao do contato',
    'descricao',
    'relato',
    'historico',
  ],
  specification: ['especificacao', 'especificacao ra', 'motivo', 'motivo atendimento', 'ra'],
  requestType: ['tipo de solicitacao', 'tipo solicitacao', 'tipo'],
  attendanceDate: ['data de atendimento', 'data atendimento', 'data da entrada', 'data de entrada', 'data'],
  closingDate: ['data de encerramento', 'data encerramento', 'data do encerramento'],
  status: ['situacao', 'status', 'estado'],
  raNumber: ['numero do ra', 'numero ra', 'n ra', 'protocolo', 'numero'],
  registration: ['matricula', 'inscricao'],
  clientName: ['cliente', 'nome cliente', 'nome do cliente', 'solicitante'],
  propertyProfile: ['perfil do imovel', 'perfil imovel', 'perfil', 'categoria'],
  agent: [
    'usuario',
    'usuario abertura',
    'usuario de abertura',
    'usuario atendimento',
    'usuario criacao',
    'usuario registro',
    'aberto por',
    'registrado por',
    'atendente',
    'operador',
    'colaborador',
    'agente',
    'responsavel',
    'login',
  ],
} as const;

type RaColKey = keyof typeof RA_COLUMN_ALIASES;

function buildRaHeaderMap(headers: string[]): Partial<Record<RaColKey, string>> {
  const map: Partial<Record<RaColKey, string>> = {};
  const used = new Set<string>();
  const normalized = headers.map((h) => ({raw: h, norm: normHeader(h)}));

  const isAllowed = (key: RaColKey, norm: string): boolean => {
    if (key === 'attendanceDate' && norm.includes('encerramento')) return false;
    if (key === 'closingDate' && (norm.includes('atendimento') || norm.includes('entrada'))) return false;
    if (key === 'raNumber' && norm.includes('matricula')) return false;
    return true;
  };

  (Object.keys(RA_COLUMN_ALIASES) as RaColKey[]).forEach((key) => {
    const aliases = RA_COLUMN_ALIASES[key];
    for (const alias of aliases) {
      const hit = normalized.find((h) => !used.has(h.raw) && h.norm === alias && isAllowed(key, h.norm));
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
          isAllowed(key, h.norm) &&
          (h.norm.includes(alias) || (alias.length >= 5 && alias.includes(h.norm) && h.norm.length >= 4)),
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

const UNFILLED_PLACEHOLDERS: {pattern: RegExp; label: string}[] = [
  {pattern: /\(\s*NOME DO CLIENTE/i, label: '(NOME DO CLIENTE...)'},
  {pattern: /TELEFONE DO CLIENTE\s*\)/i, label: '(...TELEFONE DO CLIENTE)'},
  {pattern: /\(\s*RELATO DO ATENDIMENTO\s*\)/i, label: '(RELATO DO ATENDIMENTO)'},
  {pattern: /XX\/XXXX/i, label: 'xx/xxxx'},
  {
    pattern: /\(\s*SEGUNDA VIA DE FATURA\s*\/\s*EXTRATO DE DEBITO\s*\)/i,
    label: '(SEGUNDA VIA DE FATURA / EXTRATO DE DÉBITO)',
  },
  {
    pattern: /\(\s*NESSE IMOVEL\s*\/\s*NESSA RUA\s*\/\s*NESSA AREA\s*\)/i,
    label: '(NESSE IMOVEL/NESSA RUA/NESSA AREA)',
  },
  {pattern: /\(\s*DATA\s*\)/i, label: '(DATA)'},
  {pattern: /\[\s*PROXIMO A\s*\/\s*EM FRENTE/i, label: '[PROXIMO A/ EM FRENTE...]'},
  {
    pattern: /\(\s*ESTE IMOVEL\s*\/\s*PONTO DE REFERENCIA\s*\)/i,
    label: '(ESTE IMÓVEL/PONTO DE REFERÊNCIA)',
  },
  {
    pattern: /\(\s*INDICAR PONTO DE REFERENCIA\s*\)/i,
    label: '(INDICAR PONTO DE REFERÊNCIA)',
  },
  {pattern: /\[\s*ESTE IMOVEL/i, label: '[ESTE IMÓVEL...]'},
];

function extractPhoneTailList(text: string): string[] {
  const matches = text.match(/(?:\d[\s\-\(\)\.]*){8,13}/g);
  if (!matches) return [];
  const tails: string[] = [];
  for (const m of matches) {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 13) {
      tails.push(digits.slice(-8));
    }
  }
  return Array.from(new Set(tails));
}

function hasContactPhone(normObs: string): boolean {
  return extractPhoneTailList(normObs).length > 0;
}

function hasClientNameBeforeOrWithPhone(normObs: string): boolean {
  const withoutDigits = normObs.replace(/\d+/g, ' ').replace(/[^A-Z\s]/g, ' ').trim();
  const words = withoutDigits.split(/\s+/).filter((w) => w.length >= 2);
  return words.length >= 3;
}

function isClosedStatus(status: string): boolean {
  const s = normText(status);
  if (!s || s === '-') return true;
  return (
    s.includes('ENCERRAD') ||
    s.includes('CONCLUID') ||
    s.includes('FECHAD') ||
    s.includes('FINALIZAD') ||
    s.includes('BAIXAD') ||
    s.includes('ATENDID')
  );
}

function detectCrossSpecMismatch(
  matchedSpec: string,
  normObs: string,
): {message: string; suggestedSpec: string} | null {
  const isInfoOrReiteration =
    normObs.includes('SOLICITA INFORMAC') ||
    normObs.includes('REITERACAO') ||
    normObs.includes('REITERAR') ||
    normObs.includes('PASSOU DO PRAZO');

  if (matchedSpec === 'EMISSAO DE DOCUMENTOS DIVERSOS') {
    if (
      !isInfoOrReiteration &&
      !normObs.includes('FATURA') &&
      !normObs.includes('EXTRATO') &&
      !normObs.includes('SEGUNDA VIA') &&
      !normObs.includes('2 VIA')
    ) {
      if (normObs.includes('VAZAMENTO NO HIDROMETRO')) {
        return {
          message:
            'Relato descreve vazamento no hidrômetro, mas foi aberto como Emissão de Documentos Diversos.',
          suggestedSpec: 'RETIRADA DE VAZAMENTO NO HIDROMETRO',
        };
      }
      if (normObs.includes('FALTA D AGUA') || normObs.includes('FALTA DE AGUA')) {
        return {
          message: 'Relato descreve falta de água sem indicação de pedido de informação/reiteração.',
          suggestedSpec: 'RECLAMACAO DE FALTA DE AGUA',
        };
      }
    }
    return null;
  }

  if (matchedSpec === 'RECLAMACAO DE FALTA DE AGUA') {
    if (normObs.includes('VAZAMENTO') && !normObs.includes('FALTA')) {
      return {
        message: 'Relato trata de vazamento, mas a especificação aberta foi Reclamação de Falta de Água.',
        suggestedSpec: normObs.includes('HIDROMETRO')
          ? 'RETIRADA DE VAZAMENTO NO HIDROMETRO'
          : 'RETIRADA DE VAZAMENTO DA REDE DE AGUA',
      };
    }
    if (
      (normObs.includes('SEGUNDA VIA') || normObs.includes('FATURA') || normObs.includes('EXTRATO')) &&
      !normObs.includes('FALTA')
    ) {
      return {
        message: 'Relato solicita fatura/extrato, divergindo da especificação de Falta de Água.',
        suggestedSpec: 'EMISSÃO DE DOCUMENTOS DIVERSOS',
      };
    }
  }

  if (matchedSpec === 'RETIRADA DE VAZAMENTO NO HIDROMETRO') {
    if (normObs.includes('NA RUA') && !normObs.includes('HIDROMETRO')) {
      return {
        message: 'Relato indica vazamento na rua sem citar hidrômetro.',
        suggestedSpec: 'RETIRADA DE VAZAMENTO DA REDE DE AGUA',
      };
    }
    if (normObs.includes('ESGOTO')) {
      return {
        message: 'Relato cita esgoto em especificação de hidrômetro.',
        suggestedSpec: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONVENCIONAL',
      };
    }
  }

  if (matchedSpec === 'RETIRADA DE VAZAMENTO DA REDE DE AGUA') {
    if (
      normObs.includes('ALINHADO AO HIDROMETRO') ||
      (normObs.includes('CALCADA') && normObs.includes('NAO E ALINHADO'))
    ) {
      return {
        message:
          'Pelo PDF (págs. 4 e 5), vazamento alinhado ao hidrômetro ou na calçada deve ser aberto como Retirada de Vazamento do Ramal de Água.',
        suggestedSpec: 'RETIRADA DE VAZAMENTO DO RAMAL DE AGUA',
      };
    }
    if (normObs.includes('ESGOTO')) {
      return {
        message: 'Relato cita esgoto, mas a especificação aberta é de Rede de Água.',
        suggestedSpec: 'DESOBSTRUÇÃO DE REDE DE ESGOTO CONVENCIONAL',
      };
    }
  }

  if (matchedSpec === 'RETIRADA DE VAZAMENTO DO RAMAL DE AGUA') {
    if (normObs.includes('ESGOTO')) {
      return {
        message: 'Relato cita esgoto, mas a especificação aberta é de Ramal de Água.',
        suggestedSpec: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONVENCIONAL',
      };
    }
  }

  if (matchedSpec === 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONDOMINIAL') {
    if (normObs.includes('CALCADA') && !normObs.includes('QUINTAL') && !normObs.includes('DENTRO')) {
      return {
        message:
          'Pelo PDF (pág. 6), esgoto na calçada utiliza Desobstrução do Ramal de Esgoto Convencional.',
        suggestedSpec: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONVENCIONAL',
      };
    }
    if (
      (normObs.includes('NESTA RUA') || normObs.includes('PELA RUA') || normObs.includes('NA RUA')) &&
      !normObs.includes('QUINTAL') &&
      !normObs.includes('DENTRO')
    ) {
      return {
        message:
          'Pelo PDF (pág. 6), esgoto retornando pela rua utiliza Desobstrução de Rede de Esgoto Convencional.',
        suggestedSpec: 'DESOBSTRUÇÃO DE REDE DE ESGOTO CONVENCIONAL',
      };
    }
  }

  if (matchedSpec === 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONVENCIONAL') {
    if (normObs.includes('QUINTAL') || normObs.includes('RALO') || normObs.includes('DENTRO DO IMOVEL')) {
      return {
        message:
          'Pelo PDF (pág. 6), esgoto no quintal/interior do imóvel utiliza Desobstrução do Ramal de Esgoto Condominial.',
        suggestedSpec: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONDOMINIAL',
      };
    }
  }

  if (matchedSpec === 'DESOBSTRUCAO DE REDE DE ESGOTO CONVENCIONAL') {
    if (normObs.includes('QUINTAL') || normObs.includes('RALO') || normObs.includes('DENTRO DO IMOVEL')) {
      return {
        message: 'Pelo PDF (pág. 6), esgoto no quintal/interior utiliza Ramal Condominial.',
        suggestedSpec: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONDOMINIAL',
      };
    }
    if (normObs.includes('CALCADA') && !normObs.includes('RUA')) {
      return {
        message: 'Pelo PDF (pág. 6), esgoto na calçada utiliza Ramal Convencional.',
        suggestedSpec: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONVENCIONAL',
      };
    }
  }

  return null;
}

function findMatchingScript(
  normSpec: string,
  normObs: string,
  scripts: RaScriptParameter[],
): {script: RaScriptParameter | null; bySpecMatch: boolean} {
  const active = scripts.filter((s) => s.enabled !== false);
  const exactMatches = active.filter((s) => s.normalizedSpec === normSpec);
  if (exactMatches.length === 1) {
    return {script: exactMatches[0], bySpecMatch: true};
  }
  if (exactMatches.length > 1) {
    if (
      normObs.includes('SEGUNDA VIA') ||
      normObs.includes('2 VIA') ||
      normObs.includes('2A VIA') ||
      normObs.includes('FATURA') ||
      normObs.includes('EXTRATO')
    ) {
      return {
        script: exactMatches.find((s) => s.id === 'ra-segunda-via') ?? exactMatches[0],
        bySpecMatch: true,
      };
    }
    if (
      normObs.includes('REITERACAO') ||
      normObs.includes('REITERAR') ||
      normObs.includes('ATRASO') ||
      normObs.includes('PASSOU DO PRAZO')
    ) {
      return {
        script: exactMatches.find((s) => s.id === 'ra-reiteracao') ?? exactMatches[0],
        bySpecMatch: true,
      };
    }
    return {script: exactMatches[0], bySpecMatch: true};
  }

  const partial = active.find(
    (s) =>
      normSpec.length >= 6 &&
      (normSpec.includes(s.normalizedSpec) || s.normalizedSpec.includes(normSpec)),
  );
  if (partial) {
    return {script: partial, bySpecMatch: true};
  }

  return {script: null, bySpecMatch: false};
}

function inferScriptFromObservation(
  normObs: string,
  scripts: RaScriptParameter[],
): RaScriptParameter | null {
  const active = scripts.filter((s) => s.enabled !== false);
  if (normObs.includes('FALTA') && normObs.includes('AGUA')) {
    return active.find((s) => s.id === 'falta-agua') ?? null;
  }
  if (normObs.includes('HIDROMETRO') && normObs.includes('VAZAMENTO')) {
    return active.find((s) => s.id === 'vazamento-hidrometro') ?? null;
  }
  if (normObs.includes('SEGUNDA VIA') || normObs.includes('FATURA') || normObs.includes('EXTRATO')) {
    return active.find((s) => s.id === 'ra-segunda-via') ?? null;
  }
  if (normObs.includes('REITERACAO')) {
    return active.find((s) => s.id === 'ra-reiteracao') ?? null;
  }
  if (normObs.includes('QUINTAL') && (normObs.includes('ESGOTO') || normObs.includes('VAZAMENTO'))) {
    return active.find((s) => s.id === 'esgoto-condominial') ?? null;
  }
  if (normObs.includes('ESGOTO') && normObs.includes('RUA')) {
    return active.find((s) => s.id === 'esgoto-rede-rua') ?? null;
  }
  // Check custom scripts by keyword score
  for (const s of active) {
    if (
      s.requiredAnyKeywords.length > 0 &&
      s.requiredAnyKeywords.every((grp) => grp.some((kw) => normObs.includes(normText(kw))))
    ) {
      return s;
    }
  }
  return null;
}

export function auditRaRecord(
  params: {
    specification: string;
    observation: string;
    status: string;
  },
  scripts: RaScriptParameter[] = RA_SCRIPT_PARAMETERS,
): {
  matchedScriptId: string | null;
  matchedScriptTitle: string | null;
  isCompliant: boolean;
  issues: RaAuditIssue[];
  suggestedSpecification: string | null;
} {
  const issues: RaAuditIssue[] = [];
  const normSpec = normText(params.specification);
  const normObs = normText(params.observation);

  if (!normSpec) {
    issues.push({
      category: 'unknown_specification',
      categoryLabel: 'Especificação ausente',
      message: 'Coluna "Especificação" vazia na planilha.',
    });
  }

  const {script, bySpecMatch} = normSpec
    ? findMatchingScript(normSpec, normObs, scripts)
    : {script: null, bySpecMatch: false};

  let suggestedSpecification: string | null = null;

  if (normSpec && !bySpecMatch) {
    const inferred = inferScriptFromObservation(normObs, scripts);
    suggestedSpecification = inferred ? inferred.specification : null;
    issues.push({
      category: 'unknown_specification',
      categoryLabel: 'Fora do parâmetro (PDF)',
      message: `Especificação "${params.specification.trim()}" não consta nos scripts ativos configurados.`,
    });
  }

  if (!normObs) {
    issues.push({
      category: 'missing_min_info',
      categoryLabel: 'Falta informação mínima',
      message: 'Coluna "Observação" vazia — não contém o relato nem os dados do cliente.',
    });
    return {
      matchedScriptId: script?.id ?? null,
      matchedScriptTitle: script?.title ?? null,
      isCompliant: false,
      issues,
      suggestedSpecification,
    };
  }

  const foundPlaceholders = UNFILLED_PLACEHOLDERS.filter((p) => p.pattern.test(normObs)).map(
    (p) => p.label,
  );
  if (foundPlaceholders.length > 0) {
    issues.push({
      category: 'unfilled_placeholder',
      categoryLabel: 'Script sem edição',
      message: `Script colado sem preencher lacuna(s): ${foundPlaceholders.slice(0, 3).join(', ')}.`,
    });
  }

  if (!hasContactPhone(normObs)) {
    issues.push({
      category: 'missing_min_info',
      categoryLabel: 'Falta informação mínima',
      message: 'Observação sem telefone de contato do cliente (exigido em todos os scripts do PDF).',
    });
  } else if (!hasClientNameBeforeOrWithPhone(normObs)) {
    issues.push({
      category: 'missing_min_info',
      categoryLabel: 'Falta informação mínima',
      message: 'Observação sem nome do cliente ou descrição mínima do atendimento.',
    });
  }

  if (normObs.length < 22) {
    issues.push({
      category: 'missing_min_info',
      categoryLabel: 'Falta informação mínima',
      message: 'Descrição muito curta para conter os dados mínimos exigidos pelo script.',
    });
  }

  if (script) {
    if (script.mustCloseRa && params.status.trim() && !isClosedStatus(params.status)) {
      issues.push({
        category: 'unclosed_ra',
        categoryLabel: 'RA não encerrado',
        message: `Pelo PDF, "${script.specification}" exige encerramento do RA (situação atual: "${params.status.trim()}").`,
      });
    }

    const mismatch = detectCrossSpecMismatch(script.normalizedSpec, normObs);
    if (mismatch) {
      suggestedSpecification = mismatch.suggestedSpec;
      issues.push({
        category: 'script_deviation',
        categoryLabel: 'Desvio do script padrão',
        message: mismatch.message,
      });
    } else if (script.requiredAnyKeywords.length > 0) {
      const missingGroups = script.requiredAnyKeywords.filter(
        (group) => group.length > 0 && !group.some((kw) => normObs.includes(normText(kw))),
      );

      if (missingGroups.length === script.requiredAnyKeywords.length && script.requiredAnyKeywords.length >= 2) {
        issues.push({
          category: 'script_deviation',
          categoryLabel: 'Desvio do script padrão',
          message: `Observação desvia totalmente do script padrão esperado para "${script.title}".`,
        });
      } else if (missingGroups.length > 0) {
        if (script.id === 'ra-segunda-via') {
          issues.push({
            category: 'missing_min_info',
            categoryLabel: 'Falta informação mínima',
            message: 'Pedido de 2ª via/extrato sem informar claramente o mês/ano de referência (MM/AAAA).',
          });
        } else if (script.id === 'falta-agua') {
          issues.push({
            category: 'missing_min_info',
            categoryLabel: 'Falta informação mínima',
            message: 'Falta de Água exige informar abrangência (imóvel/rua/área) e desde quando (data).',
          });
        } else if (script.id === 'vazamento-rede-agua' || script.id === 'esgoto-rede-rua') {
          issues.push({
            category: 'missing_min_info',
            categoryLabel: 'Falta informação mínima',
            message: 'Ocorrência na rua exige informar ponto de referência / em frente ao imóvel.',
          });
        } else {
          const sampleMissing = missingGroups
            .slice(0, 2)
            .map((g) => g.slice(0, 3).join('/'))
            .join(' + ');
          issues.push({
            category: 'script_deviation',
            categoryLabel: 'Desvio / Info incompleta',
            message: `Observação incompleta frente ao script "${script.title}" (esperado: ${sampleMissing}).`,
          });
        }
      }
    }
  }

  return {
    matchedScriptId: script?.id ?? null,
    matchedScriptTitle: script?.title ?? null,
    isCompliant: issues.length === 0,
    issues,
    suggestedSpecification,
  };
}

function calculateBusinessDays(startUtcMs: number, endUtcMs: number): number {
  if (endUtcMs <= startUtcMs) return 0;
  const totalDays = (endUtcMs - startUtcMs) / 86_400_000;
  const wholeDays = Math.floor(totalDays);
  const remainder = totalDays - wholeDays;

  let businessCount = 0;
  const cursor = new Date(startUtcMs);
  for (let i = 0; i < wholeDays; i++) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      businessCount += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const remDow = cursor.getUTCDay();
  if (remDow !== 0 && remDow !== 6) {
    businessCount += remainder;
  }
  return businessCount;
}

function inferFallbackSla(normSpec: string): {limitDays: number; business: boolean} | null {
  if (normSpec.includes('FALTA DE AGUA') || normSpec.includes('ESGOTO')) {
    return {limitDays: 3, business: false};
  }
  if (normSpec.includes('REDE DE AGUA')) {
    return {limitDays: 3, business: true};
  }
  if (normSpec.includes('HIDROMETRO')) {
    return {limitDays: 5, business: false};
  }
  if (normSpec.includes('RAMAL DE AGUA')) {
    return {limitDays: 5, business: true};
  }
  return null;
}

function isServiceRaForDuplicateCheck(record: RaRecord, script: RaScriptParameter | undefined): boolean {
  const normSpec = normText(record.specification);
  const normObs = normText(record.observation);

  // Follow-up / Info / Reiteração are explicitly allowed by PDF without duplicating OS
  if (
    normSpec.includes('EMISSAO DE DOCUMENTOS') ||
    script?.id === 'ra-info' ||
    script?.id === 'ra-segunda-via' ||
    script?.id === 'ra-reiteracao' ||
    normObs.includes('REITERACAO') ||
    normObs.includes('RA SIMPLIFICADO')
  ) {
    return false;
  }
  return true;
}

function normalizeRegistrationKey(reg: string): string {
  const cleaned = reg.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!cleaned || cleaned === '0' || cleaned === 'SEMMATRICULA' || cleaned === 'NAOINFORMADA') {
    return '';
  }
  return cleaned;
}

export function applyPortfolioRaRules(
  records: RaRecord[],
  scripts: RaScriptParameter[] = RA_SCRIPT_PARAMETERS,
): RaRecord[] {
  const activeScripts = scripts.filter((s) => s.enabled !== false);
  const scriptById = new Map(activeScripts.map((s) => [s.id, s]));

  // Determine latest dataset timestamp for RAs that are still open without closingDate
  let latestDatasetUtcMs = 0;
  for (const r of records) {
    if (r.attendanceUtcMs !== null && r.attendanceUtcMs > latestDatasetUtcMs) {
      latestDatasetUtcMs = r.attendanceUtcMs;
    }
    if (r.closingUtcMs !== null && r.closingUtcMs > latestDatasetUtcMs) {
      latestDatasetUtcMs = r.closingUtcMs;
    }
  }

  // Group service RAs by normalized Matricula to detect sequential duplicates
  const regGroups = new Map<string, RaRecord[]>();
  for (const r of records) {
    const regKey = normalizeRegistrationKey(r.registration);
    if (!regKey) continue;
    const script = r.matchedScriptId ? scriptById.get(r.matchedScriptId) : undefined;
    if (!isServiceRaForDuplicateCheck(r, script)) continue;
    const list = regGroups.get(regKey) ?? [];
    list.push(r);
    regGroups.set(regKey, list);
  }

  const duplicateMap = new Map<string, {groupSize: number; otherRas: string[]}>();
  for (const [, list] of regGroups.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(
      (a, b) => (a.attendanceUtcMs ?? 0) - (b.attendanceUtcMs ?? 0) || a.rowNumber - b.rowNumber,
    );
    // Check sequential service RAs within 15 days or open simultaneously
    for (let i = 0; i < sorted.length; i++) {
      const current = sorted[i];
      const nearbyOthers = sorted.filter((other) => {
        if (other.id === current.id) return false;
        if (current.attendanceUtcMs === null || other.attendanceUtcMs === null) return true;
        const diffDays = Math.abs(current.attendanceUtcMs - other.attendanceUtcMs) / 86_400_000;
        return diffDays <= 15;
      });
      if (nearbyOthers.length > 0) {
        duplicateMap.set(current.id, {
          groupSize: nearbyOthers.length + 1,
          otherRas: nearbyOthers.map((o) => o.raNumber),
        });
      }
    }
  }

  return records.map((r) => {
    // Strip any previously applied portfolio rules before recomputing
    const baseIssues = r.issues.filter(
      (i) => i.category !== 'overdue_sla' && i.category !== 'duplicate_registration',
    );
    const issues = [...baseIssues];

    const script = r.matchedScriptId ? scriptById.get(r.matchedScriptId) : undefined;
    const fallbackSla = !script ? inferFallbackSla(normText(r.specification)) : null;

    const slaLimitDays =
      script !== undefined
        ? script.deadlineDays
        : fallbackSla !== null
          ? fallbackSla.limitDays
          : null;
    const useBusinessDays =
      script !== undefined ? script.deadlineBusinessDays : (fallbackSla?.business ?? false);

    let elapsedDays: number | null = null;
    let isOverdue = false;

    if (r.attendanceUtcMs !== null) {
      const hasClosing = r.closingUtcMs !== null;
      const isClosed = isClosedStatus(r.status);
      const endUtc = hasClosing
        ? (r.closingUtcMs as number)
        : !isClosed && latestDatasetUtcMs > r.attendanceUtcMs
          ? latestDatasetUtcMs
          : null;

      if (endUtc !== null && endUtc >= r.attendanceUtcMs) {
        const rawDays = useBusinessDays
          ? calculateBusinessDays(r.attendanceUtcMs, endUtc)
          : (endUtc - r.attendanceUtcMs) / 86_400_000;
        elapsedDays = Math.round(rawDays * 10) / 10;

        if (slaLimitDays !== null && slaLimitDays > 0 && elapsedDays > slaLimitDays) {
          isOverdue = true;
          const unitLabel = useBusinessDays ? 'dia(s) úteis' : 'dia(s)';
          const refLabel = hasClosing
            ? `até encerramento (${r.closingDateDisplay})`
            : 'em aberto na base';
          issues.push({
            category: 'overdue_sla',
            categoryLabel: 'Prazo excedido (SLA)',
            message: `Prazo do PDF ultrapassado: ${elapsedDays.toFixed(1).replace('.', ',')} ${unitLabel} ${refLabel} (limite: ${slaLimitDays} ${unitLabel}).`,
          });
        }
      }
    }

    const dupInfo = duplicateMap.get(r.id);
    const isDuplicateRegistration = Boolean(dupInfo);
    const duplicateGroupSize = dupInfo ? dupInfo.groupSize : 1;

    if (dupInfo) {
      issues.push({
        category: 'duplicate_registration',
        categoryLabel: 'Duplicidade por Matrícula',
        message: `Matrícula ${r.registration} possui ${dupInfo.groupSize} R.A.s de serviço em sequência (${dupInfo.otherRas.slice(0, 3).join(', ')}). Pelo PDF, evitar nova OS e abrir apenas RA Simplificado ou Reiteração.`,
      });
    }

    return {
      ...r,
      elapsedDays,
      slaLimitDays,
      isOverdue,
      duplicateGroupSize,
      isDuplicateRegistration,
      issues,
      isCompliant: issues.length === 0,
    };
  });
}

export function reAuditRaRecords(
  records: RaRecord[],
  scripts: RaScriptParameter[],
): RaRecord[] {
  const baseReAudited = records.map((r) => {
    const audit = auditRaRecord(
      {
        specification: r.specification === 'Não informada' ? '' : r.specification,
        observation: r.observation,
        status: r.status === '-' ? '' : r.status,
      },
      scripts,
    );
    return {
      ...r,
      ...audit,
    };
  });
  return applyPortfolioRaRules(baseReAudited, scripts);
}

export async function parseRaSpreadsheetFile(
  file: File,
  scripts: RaScriptParameter[] = RA_SCRIPT_PARAMETERS,
): Promise<RaParsedWorkbook> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, {type: 'array', cellDates: false});

  if (workbook.SheetNames.length === 0) {
    throw new Error('A planilha não possui abas legíveis.');
  }

  const preferredSheet =
    workbook.SheetNames.find((n) => {
      const h = normHeader(n);
      return h.includes('ra') || h.includes('motivo') || h.includes('especific') || h.includes('atendimento');
    }) ?? workbook.SheetNames[0];

  const sheet = workbook.Sheets[preferredSheet];
  const formattedRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    raw: false,
    defval: '',
  });
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    raw: true,
    defval: '',
  });

  if (formattedRows.length === 0) {
    throw new Error(`A aba "${preferredSheet}" está vazia.`);
  }

  const headers = Object.keys(formattedRows[0]);
  const colMap = buildRaHeaderMap(headers);
  const warnings: string[] = [];

  if (!colMap.specification) {
    warnings.push(`Coluna "Especificação" não encontrada automaticamente na aba "${preferredSheet}".`);
  }
  if (!colMap.observation) {
    warnings.push(`Coluna "Observação" não encontrada automaticamente na aba "${preferredSheet}".`);
  }

  const baseRecords: RaRecord[] = [];

  for (let i = 0; i < formattedRows.length; i++) {
    const fmtRow = formattedRows[i];
    const rawRow = rawRows[i] ?? fmtRow;

    const get = (key: RaColKey): {fmt: unknown; raw: unknown} => {
      const col = colMap[key];
      if (!col) return {fmt: '', raw: ''};
      return {fmt: fmtRow[col], raw: rawRow[col]};
    };

    const specVal = get('specification');
    const obsVal = get('observation');
    const reqVal = get('requestType');
    const attDateVal = get('attendanceDate');
    const closeDateVal = get('closingDate');
    const statusVal = get('status');
    const raNumVal = get('raNumber');
    const regVal = get('registration');
    const clientVal = get('clientName');
    const profileVal = get('propertyProfile');
    const agentVal = get('agent');

    const specification = String(specVal.fmt ?? '').trim();
    const observation = String(obsVal.fmt ?? '').trim();
    const raNumber = String(raNumVal.fmt ?? '').trim();

    if (!specification && !observation && !raNumber) continue;

    const startDt = parseBrazilianDateTime(attDateVal.raw, attDateVal.fmt);
    const endDt = parseBrazilianDateTime(closeDateVal.raw, closeDateVal.fmt);
    const status = String(statusVal.fmt ?? '').trim() || '-';

    const audit = auditRaRecord({specification, observation, status}, scripts);

    baseRecords.push({
      id: `ra-${i + 1}-${raNumber || i}`,
      rowNumber: i + 2,
      raNumber: raNumber || `RA-${i + 1}`,
      registration: String(regVal.fmt ?? '').trim() || '-',
      clientName: String(clientVal.fmt ?? '').trim() || '-',
      propertyProfile: String(profileVal.fmt ?? '').trim() || 'Não informado',
      specification: specification || 'Não informada',
      requestType: String(reqVal.fmt ?? '').trim(),
      observation,
      attendanceDateIso: startDt ? startDt.isoDate : 'Sem data',
      attendanceDateDisplay: startDt
        ? startDt.dateTimeDisplay
        : String(attDateVal.fmt ?? '').trim() || '-',
      attendanceUtcMs: startDt ? startDt.utcMs : null,
      closingDateDisplay: endDt
        ? endDt.dateTimeDisplay
        : String(closeDateVal.fmt ?? '').trim() || '-',
      closingUtcMs: endDt ? endDt.utcMs : null,
      status,
      agent: String(agentVal.fmt ?? '').trim() || 'Não informado',
      elapsedDays: null,
      slaLimitDays: null,
      isOverdue: false,
      duplicateGroupSize: 1,
      isDuplicateRegistration: false,
      ...audit,
    });
  }

  if (baseRecords.length === 0) {
    throw new Error('Nenhum registro de R.A. encontrado na planilha.');
  }

  const records = applyPortfolioRaRules(baseRecords, scripts);

  return {
    fileName: file.name,
    sheetName: preferredSheet,
    records,
    warnings,
    isSample: false,
  };
}

export function computeRaMotiveMetrics(records: RaRecord[]): RaMotiveMetric[] {
  const total = records.length;
  const map = new Map<string, RaRecord[]>();
  for (const r of records) {
    const key = r.specification || 'Não informada';
    const arr = map.get(key) ?? [];
    arr.push(r);
    map.set(key, arr);
  }

  return Array.from(map.entries())
    .map(([specification, list]) => {
      const errorCount = list.filter((r) => !r.isCompliant).length;
      const overdueCount = list.filter((r) => r.isOverdue).length;
      const duplicateCount = list.filter((r) => r.isDuplicateRegistration).length;
      const compliantCount = list.length - errorCount;
      return {
        specification,
        totalCount: list.length,
        compliantCount,
        errorCount,
        overdueCount,
        duplicateCount,
        sharePercent: total > 0 ? (list.length / total) * 100 : 0,
        errorRatePercent: list.length > 0 ? (errorCount / list.length) * 100 : 0,
        matchedScriptTitle: list.find((r) => r.matchedScriptTitle)?.matchedScriptTitle ?? null,
      };
    })
    .sort((a, b) => b.totalCount - a.totalCount);
}

export function computeRaTmaCrossAnalysis(
  raRecords: RaRecord[],
  tmaRecords: AttendanceRecord[],
): RaTmaCrossAnalysis {
  const overallTmaSeconds = avgDuration(tmaRecords);

  const byProtocol = new Map<string, AttendanceRecord[]>();
  const byPhoneTailAndDate = new Map<string, AttendanceRecord[]>();
  const byPhoneTail = new Map<string, AttendanceRecord[]>();
  const byAgentAndDate = new Map<string, AttendanceRecord[]>();
  const byDateAndHour = new Map<string, AttendanceRecord[]>();
  const phoneRecontactCount = new Map<string, number>();

  const pushMap = (map: Map<string, AttendanceRecord[]>, key: string, rec: AttendanceRecord) => {
    if (!key) return;
    const arr = map.get(key) ?? [];
    arr.push(rec);
    map.set(key, arr);
  };

  for (const t of tmaRecords) {
    const protoNorm = String(t.protocol ?? '').replace(/\W/g, '').toUpperCase();
    if (protoNorm && protoNorm !== '-' && protoNorm.length >= 4) {
      pushMap(byProtocol, protoNorm, t);
    }
    const tails = extractPhoneTailList(String(t.customerNumber ?? ''));
    for (const tail of tails) {
      pushMap(byPhoneTail, tail, t);
      phoneRecontactCount.set(tail, (phoneRecontactCount.get(tail) ?? 0) + 1);
      if (t.attendanceDate && t.attendanceDate !== 'Sem data') {
        pushMap(byPhoneTailAndDate, `${tail}|${t.attendanceDate}`, t);
      }
    }
    const agentNorm = normText(t.agent);
    if (agentNorm && agentNorm !== 'NAO INFORMADO' && t.attendanceDate !== 'Sem data') {
      pushMap(byAgentAndDate, `${agentNorm}|${t.attendanceDate}`, t);
    }
    if (t.attendanceDate && t.attendanceDate !== 'Sem data') {
      pushMap(byDateAndHour, `${t.attendanceDate}|${t.entryHour}`, t);
    }
  }

  // Count how many times each Matricula / phone appears across RAs for recontact detection
  const raRegCounts = new Map<string, number>();
  const raPhoneCounts = new Map<string, number>();
  for (const ra of raRecords) {
    const regKey = normalizeRegistrationKey(ra.registration);
    if (regKey) raRegCounts.set(regKey, (raRegCounts.get(regKey) ?? 0) + 1);
    for (const tail of extractPhoneTailList(ra.observation)) {
      raPhoneCounts.set(tail, (raPhoneCounts.get(tail) ?? 0) + 1);
    }
  }

  const bySpec = new Map<
    string,
    {
      ras: RaRecord[];
      directContacts: Map<string, AttendanceRecord>;
      correlatedContacts: Map<string, AttendanceRecord>;
      matchedRaIds: Set<string>;
      recontactRaIds: Set<string>;
    }
  >();

  let totalDirectMatches = 0;
  const globalMatchedRaIds = new Set<string>();

  for (const ra of raRecords) {
    const spec = ra.specification || 'Não informada';
    let entry = bySpec.get(spec);
    if (!entry) {
      entry = {
        ras: [],
        directContacts: new Map(),
        correlatedContacts: new Map(),
        matchedRaIds: new Set(),
        recontactRaIds: new Set(),
      };
      bySpec.set(spec, entry);
    }
    entry.ras.push(ra);

    const raProto = ra.raNumber.replace(/\W/g, '').toUpperCase();
    const obsTails = extractPhoneTailList(ra.observation);
    let directHitCount = 0;

    if (raProto && byProtocol.has(raProto)) {
      const list = byProtocol.get(raProto);
      if (list && list.length > 0) {
        directHitCount += list.length;
        for (const hit of list) entry.directContacts.set(hit.id, hit);
      }
    }
    for (const tail of obsTails) {
      const sameDay =
        ra.attendanceDateIso && ra.attendanceDateIso !== 'Sem data'
          ? byPhoneTailAndDate.get(`${tail}|${ra.attendanceDateIso}`)
          : undefined;
      if (sameDay && sameDay.length > 0) {
        directHitCount += sameDay.length;
        for (const hit of sameDay) entry.directContacts.set(hit.id, hit);
      } else if (byPhoneTail.has(tail)) {
        const list = byPhoneTail.get(tail);
        if (list && list.length > 0) {
          directHitCount += list.length;
          for (const hit of list) entry.directContacts.set(hit.id, hit);
        }
      }
    }

    if (directHitCount > 0) {
      totalDirectMatches++;
      entry.matchedRaIds.add(ra.id);
      globalMatchedRaIds.add(ra.id);
    } else if (ra.attendanceDateIso && ra.attendanceDateIso !== 'Sem data') {
      // Correlated match: same Agent + Date, or Date + Hour window (±1h)
      let hasCorrelatedHit = false;
      const raAgentNorm = normText(ra.agent);
      if (raAgentNorm && raAgentNorm !== 'NAO INFORMADO' && raAgentNorm !== 'EXEMPLO') {
        const agentDay = byAgentAndDate.get(`${raAgentNorm}|${ra.attendanceDateIso}`);
        if (agentDay && agentDay.length > 0) {
          hasCorrelatedHit = true;
          for (const hit of agentDay) entry.correlatedContacts.set(hit.id, hit);
        }
      }

      if (!hasCorrelatedHit && ra.attendanceUtcMs !== null) {
        const hour = new Date(ra.attendanceUtcMs).getUTCHours();
        for (const h of [hour, hour - 1, hour + 1]) {
          if (h >= 0 && h <= 23) {
            const list = byDateAndHour.get(`${ra.attendanceDateIso}|${h}`);
            if (list && list.length > 0) {
              hasCorrelatedHit = true;
              for (const hit of list) entry.correlatedContacts.set(hit.id, hit);
            }
          }
        }
      }

      if (hasCorrelatedHit) {
        entry.matchedRaIds.add(ra.id);
        globalMatchedRaIds.add(ra.id);
      }
    }

    // Recontact check: multiple RAs on same Matricula/phone OR multiple TMA calls from same phone
    const regKey = normalizeRegistrationKey(ra.registration);
    const hasMultiRa =
      ra.isDuplicateRegistration ||
      (regKey ? (raRegCounts.get(regKey) ?? 0) >= 2 : false) ||
      obsTails.some((t) => (raPhoneCounts.get(t) ?? 0) >= 2 || (phoneRecontactCount.get(t) ?? 0) >= 2);
    if (hasMultiRa || directHitCount >= 2) {
      entry.recontactRaIds.add(ra.id);
    }
  }

  const metrics: RaTmaCrossMetric[] = Array.from(bySpec.entries())
    .map(([specification, data]) => {
      const mergedMap = new Map<string, AttendanceRecord>();
      for (const [id, rec] of data.correlatedContacts.entries()) mergedMap.set(id, rec);
      for (const [id, rec] of data.directContacts.entries()) mergedMap.set(id, rec);

      const contacts = Array.from(mergedMap.values());
      const voice = contacts.filter((c) => c.segment === 'voice');
      const chat = contacts.filter((c) => c.segment === 'chat');

      const avgTmaSeconds = avgDuration(contacts);
      const voiceTmaSeconds = avgDuration(voice);
      const chatTmaSeconds = avgDuration(chat);

      // Peak hour among matched contacts (fallback to RA entry hours)
      const hourCounts = new Map<number, number>();
      if (contacts.length > 0) {
        for (const c of contacts) {
          hourCounts.set(c.entryHour, (hourCounts.get(c.entryHour) ?? 0) + 1);
        }
      } else {
        for (const ra of data.ras) {
          if (ra.attendanceUtcMs !== null) {
            const h = new Date(ra.attendanceUtcMs).getUTCHours();
            hourCounts.set(h, (hourCounts.get(h) ?? 0) + 1);
          }
        }
      }
      const topHour = Array.from(hourCounts.entries()).sort((a, b) => b[1] - a[1])[0];
      const peakHourLabel = topHour ? `${String(topHour[0]).padStart(2, '0')}h` : '--';

      return {
        specification,
        raCount: data.ras.length,
        matchedContactsCount: contacts.length,
        directMatchesCount: data.directContacts.size,
        correlatedMatchesCount: data.correlatedContacts.size,
        voiceContactsCount: voice.length,
        chatContactsCount: chat.length,
        avgTmaSeconds,
        voiceTmaSeconds,
        chatTmaSeconds,
        tmaDeltaVsOverallSeconds:
          contacts.length > 0 && overallTmaSeconds > 0 ? avgTmaSeconds - overallTmaSeconds : 0,
        recontactRatePercent:
          data.ras.length > 0 ? (data.recontactRaIds.size / data.ras.length) * 100 : 0,
        peakHourLabel,
      };
    })
    .sort((a, b) => b.avgTmaSeconds - a.avgTmaSeconds || b.raCount - a.raCount);

  return {
    overallTmaSeconds,
    totalRaCount: raRecords.length,
    totalTmaRecords: tmaRecords.length,
    totalMatchedRaCount: globalMatchedRaIds.size,
    directMatchCount: totalDirectMatches,
    metrics,
  };
}

function buildSampleRaRows(): Record<string, string>[] {
  return [
    {
      Observacao:
        'Maria Aparecida Silva, (84) 99812-3344 Cliente solicita SEGUNDA VIA DE FATURA ENVIADO REFERENTE AO MÊS 11/2026.',
      Especificacao: 'EMISSÃO DE DOCUMENTOS DIVERSOS',
      'Data de Atendimento': '24/11/2026 09:12:00',
      'Data de Encerramento': '24/11/2026 09:17:00',
      Situacao: 'Encerrada',
      'Numero do RA': '202600112201',
      Matricula: '104523-1',
      Cliente: 'MARIA APARECIDA SILVA',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Carlos Eduardo',
    },
    {
      Observacao:
        'José Carlos Medeiros, (84) 99104-5521 RELATA FALTA D´AGUA NESSA RUA DESDE 23/11/2026. SEM OCORRENCIAS OPERACIONAIS INFORMADAS.',
      Especificacao: 'RECLAMACAO DE FALTA DE AGUA',
      'Data de Atendimento': '24/11/2026 09:35:00',
      'Data de Encerramento': '24/11/2026 09:42:00',
      Situacao: 'Em Tramitação',
      'Numero do RA': '202600112202',
      Matricula: '220981-4',
      Cliente: 'JOSE CARLOS MEDEIROS',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Ana Paula',
    },
    {
      Observacao:
        'José Carlos Medeiros, (84) 99104-5521 RELATA FALTA D´AGUA NESSE IMOVEL DESDE 23/11/2026. SEM OCORRENCIAS OPERACIONAIS INFORMADAS.',
      Especificacao: 'RECLAMACAO DE FALTA DE AGUA',
      'Data de Atendimento': '25/11/2026 10:15:00',
      'Data de Encerramento': '25/11/2026 10:21:00',
      Situacao: 'Em Tramitação',
      'Numero do RA': '202600112210',
      Matricula: '220981-4',
      Cliente: 'JOSE CARLOS MEDEIROS',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Fernanda Lima',
    },
    {
      Observacao:
        '(NOME DO CLIENTE,TELEFONE DO CLIENTE) Cliente solicita SEGUNDA VIA DE FATURA ENVIADO REFERENTE AO MÊS xx/xxxx',
      Especificacao: 'EMISSÃO DE DOCUMENTOS DIVERSOS',
      'Data de Atendimento': '24/11/2026 10:05:00',
      'Data de Encerramento': '24/11/2026 10:09:00',
      Situacao: 'Aberta',
      'Numero do RA': '202600112203',
      Matricula: '309112-8',
      Cliente: 'FRANCISCO DANTAS',
      'Perfil do Imovel': 'Comercial',
      Usuario: 'Marcos Vinicius',
    },
    {
      Observacao:
        'Ana Beatriz Lima, (84) 98821-1090 RELATA VAZAMENTO NO HIDRÔMETRO DESSE IMÓVEL.',
      Especificacao: 'RETIRADA DE VAZAMENTO NO HIDROMETRO',
      'Data de Atendimento': '19/11/2026 10:22:00',
      'Data de Encerramento': '25/11/2026 16:40:00',
      Situacao: 'Encerrada',
      'Numero do RA': '202600112204',
      Matricula: '412008-0',
      Cliente: 'ANA BEATRIZ LIMA',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Carlos Eduardo',
    },
    {
      Observacao:
        'Pedro Henrique Souza, (84) 99744-2211 informa vazamento na calçada deste imóvel. O vazamento não é alinhado ao hidrômetro.',
      Especificacao: 'RETIRADA DE VAZAMENTO DA REDE DE AGUA',
      'Data de Atendimento': '24/11/2026 11:10:00',
      'Data de Encerramento': '24/11/2026 11:16:00',
      Situacao: 'Em Tramitação',
      'Numero do RA': '202600112205',
      Matricula: '519330-2',
      Cliente: 'PEDRO HENRIQUE SOUZA',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Marcos Vinicius',
    },
    {
      Observacao:
        'Carla Ferreira, (84) 99944-7788 RELATA VAZAMENTO NA RUA, EM FRENTE À CASA Nº 420 PRÓXIMO AO MERCADINHO.',
      Especificacao: 'RETIRADA DE VAZAMENTO DA REDE DE AGUA',
      'Data de Atendimento': '24/11/2026 11:40:00',
      'Data de Encerramento': '24/11/2026 11:47:00',
      Situacao: 'Em Tramitação',
      'Numero do RA': '202600112206',
      Matricula: '601245-9',
      Cliente: 'CARLA FERREIRA',
      'Perfil do Imovel': 'Comercial',
      Usuario: 'Ana Paula',
    },
    {
      Observacao:
        'Lucas Nascimento, (84) 99450-1200 INFORMA VAZAMENTO NO QUINTAL DESTE IMOVEL, ESGOTO RETORNANDO PELO RALO DA PIA.',
      Especificacao: 'DESOBSTRUCAO DO RAMAL DE ESGOTO CONDOMINIAL',
      'Data de Atendimento': '20/11/2026 08:50:00',
      'Data de Encerramento': '25/11/2026 09:15:00',
      Situacao: 'Encerrada',
      'Numero do RA': '202600112207',
      Matricula: '702331-5',
      Cliente: 'LUCAS NASCIMENTO',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Fernanda Lima',
    },
    {
      Observacao: 'Cliente ligou reclamando e foi orientado.',
      Especificacao: 'RECLAMACAO DE FALTA DE AGUA',
      'Data de Atendimento': '25/11/2026 09:15:00',
      'Data de Encerramento': '25/11/2026 09:20:00',
      Situacao: 'Encerrada',
      'Numero do RA': '202600112208',
      Matricula: '815900-3',
      Cliente: 'SANDRA OLIVEIRA',
      'Perfil do Imovel': 'Residencial',
      Usuario: 'Marcos Vinicius',
    },
    {
      Observacao:
        'Roberto Alves, (84) 99612-8833 Cliente solicita informações sobre serviço que já passou do prazo, feito reiteração da OS anterior.',
      Especificacao: 'EMISSÃO DE DOCUMENTOS DIVERSOS',
      'Data de Atendimento': '25/11/2026 14:10:00',
      'Data de Encerramento': '25/11/2026 14:15:00',
      Situacao: 'Encerrada',
      'Numero do RA': '202600112209',
      Matricula: '918442-7',
      Cliente: 'ROBERTO ALVES',
      'Perfil do Imovel': 'Público',
      Usuario: 'Carlos Eduardo',
    },
  ];
}

export function generateSampleRaWorkbook(
  scripts: RaScriptParameter[] = RA_SCRIPT_PARAMETERS,
): RaParsedWorkbook {
  const rows = buildSampleRaRows();
  const baseRecords: RaRecord[] = rows.map((row, idx) => {
    const startDt = parseBrazilianDateTime(row['Data de Atendimento'], row['Data de Atendimento']);
    const endDt = parseBrazilianDateTime(row['Data de Encerramento'], row['Data de Encerramento']);
    const audit = auditRaRecord(
      {
        specification: row.Especificacao,
        observation: row.Observacao,
        status: row.Situacao,
      },
      scripts,
    );
    return {
      id: `sample-ra-${idx + 1}`,
      rowNumber: idx + 2,
      raNumber: row['Numero do RA'],
      registration: row.Matricula,
      clientName: row.Cliente,
      propertyProfile: row['Perfil do Imovel'],
      specification: row.Especificacao,
      requestType: '',
      observation: row.Observacao,
      attendanceDateIso: startDt ? startDt.isoDate : 'Sem data',
      attendanceDateDisplay: startDt ? startDt.dateTimeDisplay : row['Data de Atendimento'],
      attendanceUtcMs: startDt ? startDt.utcMs : null,
      closingDateDisplay: endDt ? endDt.dateTimeDisplay : row['Data de Encerramento'],
      closingUtcMs: endDt ? endDt.utcMs : null,
      status: row.Situacao,
      agent: row.Usuario || 'Não informado',
      elapsedDays: null,
      slaLimitDays: null,
      isOverdue: false,
      duplicateGroupSize: 1,
      isDuplicateRegistration: false,
      ...audit,
    };
  });

  return {
    fileName: 'planilha_exemplo_ra_motivos.xlsx',
    sheetName: 'RAs',
    records: applyPortfolioRaRules(baseRecords, scripts),
    warnings: [],
    isSample: true,
  };
}

export function downloadRaTemplateWorkbook(): void {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(buildSampleRaRows());
  ws['!cols'] = [
    {wch: 52},
    {wch: 36},
    {wch: 20},
    {wch: 20},
    {wch: 16},
    {wch: 16},
    {wch: 14},
    {wch: 24},
    {wch: 18},
    {wch: 22},
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Motivos_RA');
  XLSX.writeFile(wb, 'modelo_auditoria_ra_motivos.xlsx');
}

export function exportRaScriptsWorkbook(scripts: RaScriptParameter[]): void {
  const wb = XLSX.utils.book_new();
  const rows = scripts.map((s) => ({
    ID: s.id,
    Ativo: s.enabled ? 'SIM' : 'NAO',
    'Situacao / Titulo': s.title,
    'Tipo de Solicitacao': s.requestType,
    Especificacao: s.specification,
    'Observacao Padrao': s.standardObservation,
    Unidade: s.unit,
    'Prazo Descricao': s.deadline,
    'Prazo Dias (SLA)': s.deadlineDays,
    'Dias Uteis': s.deadlineBusinessDays ? 'SIM' : 'NAO',
    'Exige Encerrar RA': s.mustCloseRa ? 'SIM' : 'NAO',
    'Exige Gerar OS': s.requiresOs ? 'SIM' : 'NAO',
    'Palavras-Chave Obrigatorias (grupos por ;)': s.requiredAnyKeywords
      .map((g) => g.join(', '))
      .join(' ; '),
    Regras: s.notes.join(' | '),
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    {wch: 18},
    {wch: 8},
    {wch: 34},
    {wch: 28},
    {wch: 38},
    {wch: 54},
    {wch: 20},
    {wch: 22},
    {wch: 14},
    {wch: 12},
    {wch: 16},
    {wch: 14},
    {wch: 48},
    {wch: 48},
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Parametros_RA');
  XLSX.writeFile(wb, 'parametros_scripts_ra.xlsx');
}

function parseBooleanCell(value: unknown, fallback = false): boolean {
  const s = normText(value);
  if (!s) return fallback;
  return s === 'SIM' || s === 'TRUE' || s === '1' || s === 'YES' || s === 'S';
}

export function parseKeywordsInput(raw: string): string[][] {
  return raw
    .split(';')
    .map((group) =>
      group
        .split(',')
        .map((kw) => normText(kw))
        .filter((kw) => kw.length > 0),
    )
    .filter((group) => group.length > 0);
}

export async function parseRaScriptsWorkbook(file: File): Promise<RaScriptParameter[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, {type: 'array', cellDates: false});
  if (workbook.SheetNames.length === 0) {
    throw new Error('Planilha de parâmetros sem abas legíveis.');
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {raw: false, defval: ''});
  if (rows.length === 0) {
    throw new Error('A planilha de parâmetros está vazia.');
  }

  const parsed: RaScriptParameter[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const lookup = (candidates: string[]): string => {
      for (const key of Object.keys(row)) {
        const nk = normHeader(key);
        if (candidates.some((c) => nk === c || nk.includes(c))) {
          return String(row[key] ?? '').trim();
        }
      }
      return '';
    };

    const specification = lookup(['especificacao']);
    const title = lookup(['situacao', 'titulo', 'motivo']) || specification;
    if (!specification || !title) continue;

    const deadlineDaysRaw = Number(lookup(['prazo dias', 'sla', 'dias']));
    const deadlineDays = Number.isFinite(deadlineDaysRaw) && deadlineDaysRaw >= 0 ? deadlineDaysRaw : 3;
    const deadlineDesc =
      lookup(['prazo descricao', 'prazo']) ||
      (deadlineDays === 0 ? 'Encerramento imediato' : `${deadlineDays} DIAS`);
    const keywordsRaw = lookup(['palavras chave', 'palavras-chave', 'keywords']);
    const notesRaw = lookup(['regras', 'observacoes', 'notas']);
    const idRaw = lookup(['id']);

    parsed.push({
      id: idRaw || `custom-${Date.now()}-${i + 1}`,
      title,
      requestType: lookup(['tipo de solicitacao', 'tipo']) || 'PERSONALIZADO',
      specification,
      normalizedSpec: normalizeRaSpecText(specification),
      standardObservation:
        lookup(['observacao padrao', 'script']) ||
        '(NOME DO CLIENTE,TELEFONE DO CLIENTE) RELATO DO ATENDIMENTO.',
      unit: lookup(['unidade']) || 'TRAMITAÇÃO AUTOMÁTICA',
      deadline: deadlineDesc,
      deadlineDays,
      deadlineBusinessDays: parseBooleanCell(lookup(['dias uteis', 'uteis']), false),
      mustCloseRa: parseBooleanCell(lookup(['encerrar ra', 'exige encerrar']), deadlineDays === 0),
      requiresOs: parseBooleanCell(lookup(['gerar os', 'exige os']), deadlineDays > 0),
      waterMustBeConnected: false,
      enabled: parseBooleanCell(lookup(['ativo', 'enabled']), true),
      isCustom: !idRaw || idRaw.startsWith('custom-'),
      notes: notesRaw
        ? notesRaw
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
        : [`Prazo configurado: ${deadlineDesc}`],
      requiredAnyKeywords: keywordsRaw ? parseKeywordsInput(keywordsRaw) : [],
    });
  }

  if (parsed.length === 0) {
    throw new Error(
      'Nenhuma regra válida encontrada. Inclua ao menos as colunas "Situacao / Titulo" e "Especificacao".',
    );
  }

  return parsed;
}

export function exportRaAuditReport(
  records: RaRecord[],
  motives: RaMotiveMetric[],
  scripts: RaScriptParameter[] = cloneDefaultRaScripts(),
  crossAnalysis?: RaTmaCrossAnalysis | null,
): void {
  const wb = XLSX.utils.book_new();

  const motivesSheet = XLSX.utils.aoa_to_sheet([
    [
      'Motivo / Especificação',
      'Total',
      'Conformes (PDF)',
      'Com Erro',
      'Fora do Prazo (SLA)',
      'Duplicidade Matrícula',
      '% do Fluxo',
      '% de Erro',
      'Script Referência',
    ],
    ...motives.map((m) => [
      m.specification,
      m.totalCount,
      m.compliantCount,
      m.errorCount,
      m.overdueCount,
      m.duplicateCount,
      `${m.sharePercent.toFixed(1)}%`,
      `${m.errorRatePercent.toFixed(1)}%`,
      m.matchedScriptTitle ?? 'Fora do PDF',
    ]),
  ]);
  motivesSheet['!cols'] = [
    {wch: 42},
    {wch: 10},
    {wch: 16},
    {wch: 12},
    {wch: 18},
    {wch: 20},
    {wch: 12},
    {wch: 12},
    {wch: 36},
  ];

  const auditRows = records.map((r) => ({
    'Numero do RA': r.raNumber,
    'Usuario / Operador': r.agent,
    Matricula: r.registration,
    Cliente: r.clientName,
    'Perfil do Imovel': r.propertyProfile,
    'Data de Atendimento': r.attendanceDateDisplay,
    'Data de Encerramento': r.closingDateDisplay,
    'Prazo Decorrido (dias)':
      r.elapsedDays !== null ? Number(r.elapsedDays.toFixed(1)) : '-',
    'Limite SLA (dias)': r.slaLimitDays !== null ? r.slaLimitDays : '-',
    'Status SLA': r.isOverdue ? 'Fora do Prazo' : 'Dentro do Prazo',
    'Duplicidade Matricula': r.isDuplicateRegistration
      ? `Sim (${r.duplicateGroupSize} RAs)`
      : 'Não',
    Situacao: r.status,
    Especificacao: r.specification,
    Observacao: r.observation,
    'Status Auditoria (PDF)': r.isCompliant ? 'Conforme' : 'Com Erro',
    'Erros Identificados': r.isCompliant
      ? 'Nenhum'
      : r.issues.map((i) => `[${i.categoryLabel}] ${i.message}`).join(' | '),
    'Especificacao Sugerida': r.suggestedSpecification ?? '-',
  }));
  const auditSheet = XLSX.utils.json_to_sheet(auditRows);
  auditSheet['!cols'] = [
    {wch: 16},
    {wch: 22},
    {wch: 14},
    {wch: 24},
    {wch: 16},
    {wch: 20},
    {wch: 20},
    {wch: 18},
    {wch: 14},
    {wch: 16},
    {wch: 20},
    {wch: 16},
    {wch: 36},
    {wch: 52},
    {wch: 18},
    {wch: 56},
    {wch: 36},
  ];

  const paramsSheet = XLSX.utils.aoa_to_sheet([
    [
      'Ativo',
      'Script (PDF)',
      'Tipo de Solicitação',
      'Especificação',
      'Observação Padrão',
      'Unidade',
      'Prazo',
      'Limite Dias',
      'Regras',
    ],
    ...scripts.map((p) => [
      p.enabled ? 'SIM' : 'NAO',
      p.title,
      p.requestType,
      p.specification,
      p.standardObservation,
      p.unit,
      p.deadline,
      p.deadlineDays,
      p.notes.join(' | '),
    ]),
  ]);
  paramsSheet['!cols'] = [
    {wch: 8},
    {wch: 36},
    {wch: 30},
    {wch: 38},
    {wch: 62},
    {wch: 22},
    {wch: 22},
    {wch: 12},
    {wch: 52},
  ];

  XLSX.utils.book_append_sheet(wb, motivesSheet, 'Maiores Motivos');
  XLSX.utils.book_append_sheet(wb, auditSheet, 'Auditoria Erros RA');
  XLSX.utils.book_append_sheet(wb, paramsSheet, 'Parametros PDF');

  if (crossAnalysis && crossAnalysis.totalTmaRecords > 0) {
    const crossSheet = XLSX.utils.aoa_to_sheet([
      [
        'Especificação (R.A.)',
        'Qtd R.A.s',
        'Contatos TMA Vinculados',
        'Vínculos Diretos',
        'Correlacionados',
        'TMA Médio (s)',
        'TMA Voice (s)',
        'TMA Chat (s)',
        'Desvio vs Geral (s)',
        'Taxa Recontato (%)',
        'Pico Horário',
      ],
      ...crossAnalysis.metrics.map((m) => [
        m.specification,
        m.raCount,
        m.matchedContactsCount,
        m.directMatchesCount,
        m.correlatedMatchesCount,
        Math.round(m.avgTmaSeconds),
        Math.round(m.voiceTmaSeconds),
        Math.round(m.chatTmaSeconds),
        Math.round(m.tmaDeltaVsOverallSeconds),
        `${m.recontactRatePercent.toFixed(1)}%`,
        m.peakHourLabel,
      ]),
    ]);
    crossSheet['!cols'] = [
      {wch: 40},
      {wch: 12},
      {wch: 22},
      {wch: 16},
      {wch: 16},
      {wch: 14},
      {wch: 14},
      {wch: 14},
      {wch: 18},
      {wch: 18},
      {wch: 14},
    ];
    XLSX.utils.book_append_sheet(wb, crossSheet, 'Cruzamento Motivo x TMA');
  }

  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `auditoria_motivos_ra_${stamp}.xlsx`);
}
