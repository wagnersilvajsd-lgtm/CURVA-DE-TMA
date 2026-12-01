export type NpsClassification = 'Promotor' | 'Neutro' | 'Detrator' | 'Não classificado';

export interface NpsChatRecord {
  id: string;
  rowNumber: number;
  dateIso: string; // YYYY-MM-DD or 'Sem data'
  dateDisplay: string;
  protocol: string;
  clientName: string;
  phone: string;
  agent: string;
  trunk: string; // Tronco
  channel: string; // Canal
  score: number | null; // Nota
  classification: NpsClassification;
  rawClassification: string;
  comment: string;
}

export interface NpsChatParsedWorkbook {
  fileName: string;
  sheetName: string;
  records: NpsChatRecord[];
  warnings: string[];
  isSample?: boolean;
}

export interface NpsChatSummary {
  totalCount: number;
  classifiedCount: number;
  promotersCount: number;
  neutralsCount: number;
  detractorsCount: number;
  promotersPct: number;
  neutralsPct: number;
  detractorsPct: number;
  npsScore: number; // % Promotores - % Detratores (-100..100)
  avgScore: number | null;
  commentsCount: number;
}

export interface NpsChatAgentMetric {
  agent: string;
  totalCount: number;
  promotersCount: number;
  neutralsCount: number;
  detractorsCount: number;
  npsScore: number;
  avgScore: number | null;
  commentsCount: number;
}

export interface NpsChatGroupMetric {
  name: string;
  totalCount: number;
  promotersCount: number;
  neutralsCount: number;
  detractorsCount: number;
  npsScore: number;
  avgScore: number | null;
}

export interface NpsVoiceAgentRecord {
  id: string;
  rowNumber: number;
  code: string;
  agent: string;
  p1Total: number;
  p1YesCount: number; // Sim (DETRATORA) (Qtd)
  p1YesPercent: number; // Sim (%)
  p1NoCount: number; // Não (PROMOTORA) (Qtd)
  p1NoPercent: number; // Não (%)
  p2Total: number;
  p2YesCount: number; // Sim (DETRATORA) (Qtd)
  p2YesPercent: number; // Sim (%)
  p2NoCount: number; // Não (PROMOTORA) (Qtd)
  p2NoPercent: number; // Não (%)
  combinedAvgApprovalPercent: number; // % Não (PROMOTORA) consolidada (P1 + P2)
  totalResponses: number;
}

export interface NpsVoiceParsedWorkbook {
  fileName: string;
  sheetName: string;
  records: NpsVoiceAgentRecord[];
  warnings: string[];
  isSample?: boolean;
}

export interface NpsVoiceSummary {
  agentsCount: number;
  p1TotalResponses: number;
  p1YesCount: number;
  p1NoCount: number;
  p1YesPercent: number;
  p1NoPercent: number;
  p2TotalResponses: number;
  p2YesCount: number;
  p2NoCount: number;
  p2YesPercent: number;
  p2NoPercent: number;
  combinedApprovalPercent: number;
}
