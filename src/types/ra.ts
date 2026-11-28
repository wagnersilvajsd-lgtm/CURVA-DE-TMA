export type RaErrorCategory =
  | 'unfilled_placeholder'
  | 'missing_min_info'
  | 'script_deviation'
  | 'unknown_specification'
  | 'unclosed_ra'
  | 'overdue_sla'
  | 'duplicate_registration';

export interface RaScriptParameter {
  id: string;
  title: string;
  requestType: string; // Tipo de solicitação
  specification: string; // Especificação oficial
  normalizedSpec: string;
  standardObservation: string;
  unit: string;
  deadline: string;
  deadlineDays: number; // 0 = encerramento imediato, 3 ou 5 dias
  deadlineBusinessDays: boolean;
  mustCloseRa: boolean;
  requiresOs: boolean;
  waterMustBeConnected: boolean;
  enabled: boolean;
  isCustom?: boolean;
  notes: string[];
  requiredAnyKeywords: string[][];
}

export interface RaAuditIssue {
  category: RaErrorCategory;
  categoryLabel: string;
  message: string;
}

export interface RaRecord {
  id: string;
  rowNumber: number;
  raNumber: string;
  registration: string; // Matricula
  clientName: string; // Cliente
  propertyProfile: string; // Perfil do Imovel
  specification: string; // Especificacao
  requestType: string; // Tipo de solicitacao
  observation: string; // Observacao (descricao do contato)
  attendanceDateIso: string; // YYYY-MM-DD
  attendanceDateDisplay: string; // DD/MM/YYYY HH:mm
  attendanceUtcMs: number | null;
  closingDateDisplay: string;
  closingUtcMs: number | null;
  status: string; // Situacao
  agent: string; // Atendente (opcional)
  elapsedDays: number | null;
  slaLimitDays: number | null;
  isOverdue: boolean;
  duplicateGroupSize: number;
  isDuplicateRegistration: boolean;
  matchedScriptId: string | null;
  matchedScriptTitle: string | null;
  isCompliant: boolean;
  issues: RaAuditIssue[];
  suggestedSpecification: string | null;
}

export interface RaMotiveMetric {
  specification: string;
  totalCount: number;
  compliantCount: number;
  errorCount: number;
  overdueCount: number;
  duplicateCount: number;
  sharePercent: number;
  errorRatePercent: number;
  matchedScriptTitle: string | null;
}

export interface RaParsedWorkbook {
  fileName: string;
  sheetName: string;
  records: RaRecord[];
  warnings: string[];
  isSample?: boolean;
}

export interface RaTmaCrossMetric {
  specification: string;
  raCount: number;
  matchedContactsCount: number;
  directMatchesCount: number;
  correlatedMatchesCount: number;
  voiceContactsCount: number;
  chatContactsCount: number;
  avgTmaSeconds: number;
  voiceTmaSeconds: number;
  chatTmaSeconds: number;
  tmaDeltaVsOverallSeconds: number;
  recontactRatePercent: number;
  peakHourLabel: string;
}

export interface RaTmaCrossAnalysis {
  overallTmaSeconds: number;
  totalRaCount: number;
  totalTmaRecords: number;
  totalMatchedRaCount: number;
  directMatchCount: number;
  metrics: RaTmaCrossMetric[];
}
