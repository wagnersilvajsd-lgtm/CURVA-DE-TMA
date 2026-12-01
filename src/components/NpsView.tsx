import React, {useMemo, useRef, useState} from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  MessageSquare,
  PhoneCall,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import type {
  NpsChatParsedWorkbook,
  NpsClassification,
  NpsVoiceParsedWorkbook,
} from '../types/nps';
import {
  computeNpsChatAgentMetrics,
  computeNpsChatGroupMetrics,
  computeNpsChatSummary,
  computeNpsVoiceSummary,
  downloadNpsCombinedTemplateWorkbook,
  exportNpsCombinedReport,
  generateSampleNpsChatWorkbook,
  generateSampleNpsVoiceWorkbook,
  parseNpsWorkbookFile,
} from '../utils/nps';

interface NpsViewProps {
  chatWorkbook: NpsChatParsedWorkbook | null;
  onChangeChatWorkbook: (wb: NpsChatParsedWorkbook | null) => void;
  voiceWorkbook: NpsVoiceParsedWorkbook | null;
  onChangeVoiceWorkbook: (wb: NpsVoiceParsedWorkbook | null) => void;
}

type NpsSubTab = 'chat' | 'voice';
type ClassFilter = 'all' | 'Promotor' | 'Neutro' | 'Detrator';
type VoiceSort =
  | 'volume_desc'
  | 'p1_desc'
  | 'p1_no_desc'
  | 'p2_desc'
  | 'p2_no_desc'
  | 'name_asc';

const EXPECTED_CHAT_COLUMNS = [
  'Data',
  'Protocolo',
  'Cliente',
  'Telefone',
  'Atendente',
  'Tronco',
  'Canal',
  'Nota',
  'Classificação',
  'Comentário',
];

const EXPECTED_VOICE_COLUMNS = [
  'Código',
  'Atendente',
  'P1 - Qtd. Respostas',
  'P1 - Sim (DETRATORA) (Qtd)',
  'P1 - Sim (%)',
  'P1 - Não (PROMOTORA) (Qtd)',
  'P1 - Não (%)',
  'P2 - Qtd. Respostas',
  'P2 - Sim (DETRATORA) (Qtd)',
  'P2 - Sim (%)',
  'P2 - Não (PROMOTORA) (Qtd)',
  'P2 - Não (%)',
];

const PAGE_SIZE = 20;

function formatNpsScore(score: number): string {
  const fixed = score.toFixed(1).replace('.', ',');
  return score > 0 ? `+${fixed}` : fixed;
}

function getNpsScoreColor(score: number): string {
  if (score >= 50) return 'text-teal-700';
  if (score >= 0) return 'text-amber-700';
  return 'text-red-700';
}

function getClassificationColor(c: NpsClassification): string {
  if (c === 'Promotor') return 'text-teal-700 font-semibold';
  if (c === 'Neutro') return 'text-amber-700 font-medium';
  if (c === 'Detrator') return 'text-red-700 font-semibold';
  return 'text-slate-500';
}

export const NpsView: React.FC<NpsViewProps> = ({
  chatWorkbook,
  onChangeChatWorkbook,
  voiceWorkbook,
  onChangeVoiceWorkbook,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [subTab, setSubTab] = useState<NpsSubTab>('chat');
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);

  // NPS Chat Filters
  const [chatClassFilter, setChatClassFilter] = useState<ClassFilter>('all');
  const [chatAgent, setChatAgent] = useState<string>('all');
  const [chatChannel, setChatChannel] = useState<string>('all');
  const [chatTrunk, setChatTrunk] = useState<string>('all');
  const [chatOnlyComments, setChatOnlyComments] = useState(false);
  const [chatDateStart, setChatDateStart] = useState<string>('');
  const [chatDateEnd, setChatDateEnd] = useState<string>('');
  const [chatQuery, setChatQuery] = useState<string>('');
  const [chatPage, setChatPage] = useState(1);

  // NPS Voice Filters
  const [voiceAgent, setVoiceAgent] = useState<string>('all');
  const [voiceQuery, setVoiceQuery] = useState<string>('');
  const [voiceSort, setVoiceSort] = useState<VoiceSort>('volume_desc');

  const resetChatFilters = () => {
    setChatClassFilter('all');
    setChatAgent('all');
    setChatChannel('all');
    setChatTrunk('all');
    setChatOnlyComments(false);
    setChatDateStart('');
    setChatDateEnd('');
    setChatQuery('');
    setChatPage(1);
  };

  const resetVoiceFilters = () => {
    setVoiceAgent('all');
    setVoiceQuery('');
    setVoiceSort('volume_desc');
  };

  const handleNpsFileUpload = async (file: File) => {
    setIsLoading(true);
    setErrorMsg(null);
    setParseWarnings([]);
    try {
      const parsed = await parseNpsWorkbookFile(file);
      onChangeChatWorkbook(parsed.chat ?? null);
      onChangeVoiceWorkbook(parsed.voice ?? null);
      resetChatFilters();
      resetVoiceFilters();
      setParseWarnings(parsed.warnings);

      if (parsed.voice && !parsed.chat) {
        setSubTab('voice');
      } else if (parsed.chat && !parsed.voice) {
        setSubTab('chat');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível ler a planilha de NPS. Verifique as abas de Chat e Voice.',
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadCombinedSample = () => {
    setErrorMsg(null);
    setParseWarnings([]);
    onChangeChatWorkbook(generateSampleNpsChatWorkbook());
    onChangeVoiceWorkbook(generateSampleNpsVoiceWorkbook());
    resetChatFilters();
    resetVoiceFilters();
  };

  const handleClearWorkbooks = () => {
    onChangeChatWorkbook(null);
    onChangeVoiceWorkbook(null);
    setErrorMsg(null);
    setParseWarnings([]);
    resetChatFilters();
    resetVoiceFilters();
  };

  // ============================================================================
  // CHAT COMPUTED DATA
  // ============================================================================
  const chatFilterOptions = useMemo(() => {
    if (!chatWorkbook) return {agents: [], channels: [], trunks: []};
    const agents = new Set<string>();
    const channels = new Set<string>();
    const trunks = new Set<string>();
    for (const r of chatWorkbook.records) {
      if (r.agent) agents.add(r.agent);
      if (r.channel) channels.add(r.channel);
      if (r.trunk) trunks.add(r.trunk);
    }
    return {
      agents: Array.from(agents).sort((a, b) => a.localeCompare(b, 'pt-BR')),
      channels: Array.from(channels).sort((a, b) => a.localeCompare(b, 'pt-BR')),
      trunks: Array.from(trunks).sort((a, b) => a.localeCompare(b, 'pt-BR')),
    };
  }, [chatWorkbook]);

  const chatBaseScoped = useMemo(() => {
    if (!chatWorkbook) return [];
    const q = chatQuery.trim().toLowerCase();
    return chatWorkbook.records.filter((r) => {
      if (chatAgent !== 'all' && r.agent !== chatAgent) return false;
      if (chatChannel !== 'all' && r.channel !== chatChannel) return false;
      if (chatTrunk !== 'all' && r.trunk !== chatTrunk) return false;
      if (chatOnlyComments && !r.comment.trim()) return false;
      if (chatDateStart || chatDateEnd) {
        if (!r.dateIso || r.dateIso === 'Sem data') return false;
        if (chatDateStart && r.dateIso < chatDateStart) return false;
        if (chatDateEnd && r.dateIso > chatDateEnd) return false;
      }
      if (q) {
        const hit =
          r.protocol.toLowerCase().includes(q) ||
          r.clientName.toLowerCase().includes(q) ||
          r.phone.toLowerCase().includes(q) ||
          r.agent.toLowerCase().includes(q) ||
          r.trunk.toLowerCase().includes(q) ||
          r.channel.toLowerCase().includes(q) ||
          r.comment.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [
    chatWorkbook,
    chatAgent,
    chatChannel,
    chatTrunk,
    chatOnlyComments,
    chatDateStart,
    chatDateEnd,
    chatQuery,
  ]);

  const chatFilteredRecords = useMemo(() => {
    if (chatClassFilter === 'all') return chatBaseScoped;
    return chatBaseScoped.filter((r) => r.classification === chatClassFilter);
  }, [chatBaseScoped, chatClassFilter]);

  const chatSummary = useMemo(() => computeNpsChatSummary(chatBaseScoped), [chatBaseScoped]);
  const chatAgentMetrics = useMemo(
    () => computeNpsChatAgentMetrics(chatBaseScoped),
    [chatBaseScoped],
  );
  const chatChannelMetrics = useMemo(
    () => computeNpsChatGroupMetrics(chatBaseScoped, (r) => r.channel),
    [chatBaseScoped],
  );
  const chatTrunkMetrics = useMemo(
    () => computeNpsChatGroupMetrics(chatBaseScoped, (r) => r.trunk),
    [chatBaseScoped],
  );

  const chatTotalPages = Math.max(1, Math.ceil(chatFilteredRecords.length / PAGE_SIZE));
  const chatSafePage = Math.min(chatPage, chatTotalPages);
  const chatPageRows = chatFilteredRecords.slice(
    (chatSafePage - 1) * PAGE_SIZE,
    chatSafePage * PAGE_SIZE,
  );

  // ============================================================================
  // VOICE COMPUTED DATA
  // ============================================================================
  const voiceAgentOptions = useMemo(() => {
    if (!voiceWorkbook) return [];
    return Array.from(new Set(voiceWorkbook.records.map((r) => r.agent))).sort((a, b) =>
      a.localeCompare(b, 'pt-BR'),
    );
  }, [voiceWorkbook]);

  const voiceFilteredRecords = useMemo(() => {
    if (!voiceWorkbook) return [];
    const q = voiceQuery.trim().toLowerCase();
    const list = voiceWorkbook.records.filter((r) => {
      if (voiceAgent !== 'all' && r.agent !== voiceAgent) return false;
      if (q && !r.agent.toLowerCase().includes(q) && !r.code.toLowerCase().includes(q)) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (voiceSort === 'volume_desc') return b.totalResponses - a.totalResponses;
      if (voiceSort === 'p1_no_desc') return b.p1NoPercent - a.p1NoPercent || b.p1Total - a.p1Total;
      if (voiceSort === 'p1_desc') return b.p1YesPercent - a.p1YesPercent || b.p1Total - a.p1Total;
      if (voiceSort === 'p2_no_desc') return b.p2NoPercent - a.p2NoPercent || b.p2Total - a.p2Total;
      if (voiceSort === 'p2_desc') return b.p2YesPercent - a.p2YesPercent || b.p2Total - a.p2Total;
      return a.agent.localeCompare(b.agent, 'pt-BR');
    });
  }, [voiceWorkbook, voiceAgent, voiceQuery, voiceSort]);

  const voiceSummary = useMemo(
    () => computeNpsVoiceSummary(voiceFilteredRecords),
    [voiceFilteredRecords],
  );

  const chatQuickSummary = useMemo(
    () => (chatWorkbook ? computeNpsChatSummary(chatWorkbook.records) : null),
    [chatWorkbook],
  );
  const voiceQuickSummary = useMemo(
    () => (voiceWorkbook ? computeNpsVoiceSummary(voiceWorkbook.records) : null),
    [voiceWorkbook],
  );

  const hasAnyWorkbook = Boolean(chatWorkbook || voiceWorkbook);

  return (
    <div className="space-y-6">
      {/* Hidden Unified File Input (2-sheet Excel: Chat + Voice) */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,.xlsm,.csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleNpsFileUpload(file);
          e.target.value = '';
        }}
      />

      {/* Top Segmented Sub-Tabs & Unified Upload Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-white/95 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setSubTab('chat');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'chat'
                ? 'bg-white text-[#006875] shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>
              NPS Chat{chatWorkbook ? ` (${chatWorkbook.records.length})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSubTab('voice');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'voice'
                ? 'bg-white text-sky-700 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <PhoneCall className="h-3.5 w-3.5" />
            <span>
              NPS Voice (P1 e P2){voiceWorkbook ? ` (${voiceWorkbook.records.length})` : ''}
            </span>
          </button>
        </div>

        {/* Unified Cross Status + Primary Actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          {(chatQuickSummary || voiceQuickSummary) && (
            <div className="hidden items-center gap-2 text-xs text-slate-500 tabular-nums xl:flex">
              {chatQuickSummary && (
                <span>
                  Chat NPS:{' '}
                  <strong className={`font-mono ${getNpsScoreColor(chatQuickSummary.npsScore)}`}>
                    {formatNpsScore(chatQuickSummary.npsScore)}
                  </strong>
                </span>
              )}
              {chatQuickSummary && voiceQuickSummary && <span aria-hidden="true">·</span>}
              {voiceQuickSummary && (
                <span>
                  Voice Promotora P1/P2:{' '}
                  <strong className="font-mono text-[#006875]">
                    {voiceQuickSummary.p1NoPercent.toFixed(2).replace('.', ',')}% /{' '}
                    {voiceQuickSummary.p2NoPercent.toFixed(2).replace('.', ',')}%
                  </strong>
                </span>
              )}
            </div>
          )}

          {hasAnyWorkbook && (
            <button
              type="button"
              onClick={() =>
                exportNpsCombinedReport({
                  chat: chatWorkbook
                    ? {
                        records: chatFilteredRecords,
                        summary: chatSummary,
                        agentMetrics: chatAgentMetrics,
                      }
                    : undefined,
                  voice: voiceWorkbook
                    ? {
                        records: voiceFilteredRecords,
                        summary: voiceSummary,
                      }
                    : undefined,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#006875]" />
              <span>Exportar NPS (.xlsx)</span>
            </button>
          )}

          <button
            type="button"
            disabled={isLoading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#006875] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#005560] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{hasAnyWorkbook ? 'Nova Planilha NPS' : 'Carregar Planilha NPS (Chat + Voice)'}</span>
          </button>

          {hasAnyWorkbook && (
            <button
              type="button"
              onClick={handleClearWorkbooks}
              aria-label="Limpar planilha de NPS"
              title="Limpar planilhas carregadas"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800"
        >
          {errorMsg}
        </div>
      )}

      {parseWarnings.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {parseWarnings.join(' · ')}
        </div>
      )}

      {/* ===================================================================== */}
      {/* UNIFIED EMPTY STATE (2-sheet Excel: NPS Chat + NPS Voice)             */}
      {/* ===================================================================== */}
      {!hasAnyWorkbook && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) handleNpsFileUpload(file);
          }}
          className={`rounded-xl border border-t-2 border-t-[#006875] bg-white/95 p-8 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors ${
            isDragging ? 'border-[#006875] bg-[#eef6f7]/70' : 'border-slate-200/90'
          }`}
        >
          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-2">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#cde5e8] bg-[#eef6f7] text-[#006875]">
                <MessageSquare className="h-5 w-5" />
              </div>
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-sky-700">
                <PhoneCall className="h-5 w-5" />
              </div>
            </div>

            <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
              {isLoading
                ? 'Processando planilha de NPS (Chat e Voice)...'
                : 'Carregar Planilha de NPS (Chat + Voice)'}
            </h2>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-slate-600">
              Envie <strong className="font-semibold text-slate-800">uma única planilha Excel</strong>{' '}
              contendo as duas páginas: a aba{' '}
              <strong className="font-semibold text-[#006875]">NPS Chat</strong> (avaliações com Nota,
              Classificação e Comentário) e a aba{' '}
              <strong className="font-semibold text-sky-700">NPS Voice</strong> (respostas P1 e P2 por
              Atendente). O sistema identifica e carrega as duas abas automaticamente.
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={isLoading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#006875] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#005560] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="h-4 w-4" />
                <span>Carregar Planilha NPS (Chat + Voice)</span>
              </button>

              <button
                type="button"
                onClick={downloadNpsCombinedTemplateWorkbook}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-4 w-4 text-[#006875]" />
                <span>Baixar Modelo Completo (.xlsx)</span>
              </button>

              <button
                type="button"
                onClick={handleLoadCombinedSample}
                className="inline-flex items-center gap-2 rounded-lg border border-transparent px-4 py-2.5 text-sm font-semibold text-[#006875] transition-colors hover:bg-[#eef6f7] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Explorar com Exemplo (Chat + Voice)</span>
              </button>
            </div>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-6 border-t border-slate-200 pt-6 lg:grid-cols-2">
            <div>
              <p className="text-xs font-semibold text-[#006875]">
                Página 1 · Colunas da aba NPS Chat
              </p>
              <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5">
                {EXPECTED_CHAT_COLUMNS.map((col, idx) => (
                  <li key={col} className="truncate font-mono text-[11px] text-slate-700">
                    {idx + 1}. {col}
                  </li>
                ))}
              </ul>
            </div>

            <div className="lg:border-l lg:border-slate-200 lg:pl-6">
              <p className="text-xs font-semibold text-sky-700">
                Página 2 · Colunas da aba NPS Voice (P1 OPERAÇÃO e P2 CAERN)
              </p>
              <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5">
                {EXPECTED_VOICE_COLUMNS.map((col, idx) => (
                  <li key={col} className="truncate font-mono text-[11px] text-slate-700">
                    {idx + 1}. {col}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PARTIAL SHEET NOTICE (If file only contained one of the two sheets)   */}
      {/* ===================================================================== */}
      {hasAnyWorkbook && subTab === 'chat' && !chatWorkbook && (
        <div className="rounded-xl border border-slate-200/90 bg-white/95 p-8 text-center shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="font-display text-base font-semibold text-slate-900">
            Aba de NPS Chat não encontrada nesta planilha
          </p>
          <p className="mt-1.5 text-xs text-slate-600">
            O arquivo carregado trouxe apenas os dados de <strong>NPS Voice</strong>. Para visualizar
            o Chat também, carregue uma planilha com as duas abas (Chat e Voice).
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#006875] px-4 py-2 text-xs font-semibold text-white hover:bg-[#005560] cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Carregar Nova Planilha (.xlsx)</span>
          </button>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 1: NPS CHAT                                                   */}
      {/* ===================================================================== */}

      {subTab === 'chat' && chatWorkbook && (
        <>
          {chatWorkbook.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {chatWorkbook.warnings.join(' · ')}
            </div>
          )}

          {/* Chat Filters Toolbar */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5">
            <div className="flex flex-col gap-2 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    NPS Chat · Avaliações por Cliente, Canal e Atendente
                  </h2>
                  {chatWorkbook.isSample && (
                    <span className="text-xs font-medium text-amber-700">· Planilha de exemplo</span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  Arquivo: <strong className="font-medium text-slate-700">{chatWorkbook.fileName}</strong>{' '}
                  (aba {chatWorkbook.sheetName}) · Fórmula NPS: % Promotores − % Detratores
                </p>
              </div>
              {(chatClassFilter !== 'all' ||
                chatAgent !== 'all' ||
                chatChannel !== 'all' ||
                chatTrunk !== 'all' ||
                chatOnlyComments ||
                chatDateStart !== '' ||
                chatDateEnd !== '' ||
                chatQuery !== '') && (
                <button
                  type="button"
                  onClick={resetChatFilters}
                  className="self-start text-xs font-medium text-teal-700 hover:underline whitespace-nowrap cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              {/* Classification Segmented Filter */}
              <div className="inline-flex flex-wrap items-center rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setChatClassFilter('all');
                    setChatPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    chatClassFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todos ({chatSummary.totalCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChatClassFilter('Promotor');
                    setChatPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    chatClassFilter === 'Promotor'
                      ? 'bg-white text-teal-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Promotores ({chatSummary.promotersCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChatClassFilter('Neutro');
                    setChatPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    chatClassFilter === 'Neutro'
                      ? 'bg-white text-amber-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Neutros ({chatSummary.neutralsCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChatClassFilter('Detrator');
                    setChatPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    chatClassFilter === 'Detrator'
                      ? 'bg-white text-red-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Detratores ({chatSummary.detractorsCount})
                </button>
              </div>

              <select
                aria-label="Filtrar NPS Chat por Atendente"
                value={chatAgent}
                onChange={(e) => {
                  setChatAgent(e.target.value);
                  setChatPage(1);
                }}
                className="max-w-[210px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
              >
                <option value="all">Todos os atendentes ({chatFilterOptions.agents.length})</option>
                {chatFilterOptions.agents.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filtrar NPS Chat por Canal"
                value={chatChannel}
                onChange={(e) => {
                  setChatChannel(e.target.value);
                  setChatPage(1);
                }}
                className="max-w-[170px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
              >
                <option value="all">Todos os canais</option>
                {chatFilterOptions.channels.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filtrar NPS Chat por Tronco"
                value={chatTrunk}
                onChange={(e) => {
                  setChatTrunk(e.target.value);
                  setChatPage(1);
                }}
                className="max-w-[190px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
              >
                <option value="all">Todos os troncos</option>
                {chatFilterOptions.trunks.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600">
                <span className="font-medium text-slate-500 whitespace-nowrap">Período</span>
                <input
                  type="date"
                  aria-label="Data inicial NPS Chat"
                  value={chatDateStart}
                  onChange={(e) => {
                    const val = e.target.value;
                    setChatDateStart(val);
                    if (val && chatDateEnd && val > chatDateEnd) setChatDateEnd('');
                    setChatPage(1);
                  }}
                  className="bg-transparent font-mono text-[11px] font-medium text-slate-700 tabular-nums focus:outline-none cursor-pointer"
                />
                <span className="text-slate-400" aria-hidden="true">
                  até
                </span>
                <input
                  type="date"
                  aria-label="Data final NPS Chat"
                  value={chatDateEnd}
                  onChange={(e) => {
                    const val = e.target.value;
                    setChatDateEnd(val);
                    if (val && chatDateStart && val < chatDateStart) setChatDateStart('');
                    setChatPage(1);
                  }}
                  className="bg-transparent font-mono text-[11px] font-medium text-slate-700 tabular-nums focus:outline-none cursor-pointer"
                />
              </div>

              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={chatOnlyComments}
                  onChange={(e) => {
                    setChatOnlyComments(e.target.checked);
                    setChatPage(1);
                  }}
                  className="rounded border-slate-300 text-teal-700"
                />
                <span>Com comentário</span>
              </label>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={chatQuery}
                  onChange={(e) => {
                    setChatQuery(e.target.value);
                    setChatPage(1);
                  }}
                  placeholder="Protocolo, cliente, telefone ou comentário..."
                  className="w-60 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* 4-Column Chat KPI Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-[#006875] bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Score NPS Chat</p>
              <p className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums ${getNpsScoreColor(chatSummary.npsScore)}`}>
                {formatNpsScore(chatSummary.npsScore)}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {chatSummary.promotersPct.toFixed(1)}% prom. − {chatSummary.detractorsPct.toFixed(1)}% detrat.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-emerald-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Total de Avaliações</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {chatSummary.totalCount}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {chatSummary.promotersCount} P · {chatSummary.neutralsCount} N · {chatSummary.detractorsCount} D
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-sky-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Nota Média (Chat)</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {chatSummary.avgScore !== null ? chatSummary.avgScore.toFixed(2).replace('.', ',') : '--'}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                Média aritmética da coluna Nota
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-slate-400 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Comentários Registrados</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {chatSummary.commentsCount}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {chatSummary.totalCount > 0
                  ? `${((chatSummary.commentsCount / chatSummary.totalCount) * 100).toFixed(1)}% deixaram feedback`
                  : '--'}
              </p>
            </div>
          </div>

          {/* Distribution Bar + Agent & Channel/Trunk Breakdown */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Ranking by Atendente */}
            <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6 lg:col-span-7">
              <div className="flex items-baseline justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    NPS Chat por Atendente
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Clique em um atendente para filtrar · Promotores (verde) · Neutros (âmbar) · Detratores (vermelho)
                  </p>
                </div>
                {chatAgent !== 'all' && (
                  <button
                    type="button"
                    onClick={() => {
                      setChatAgent('all');
                      setChatPage(1);
                    }}
                    className="text-xs font-medium text-teal-700 hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Mostrar todos
                  </button>
                )}
              </div>

              {/* Overall NPS Distribution Strip */}
              {chatSummary.classifiedCount > 0 && (
                <div className="mt-4">
                  <div className="flex justify-between text-[11px] font-mono text-slate-600 tabular-nums">
                    <span>Promotores: {chatSummary.promotersPct.toFixed(1)}%</span>
                    <span>Neutros: {chatSummary.neutralsPct.toFixed(1)}%</span>
                    <span>Detratores: {chatSummary.detractorsPct.toFixed(1)}%</span>
                  </div>
                  <div className="mt-1.5 flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full bg-teal-400"
                      style={{width: `${chatSummary.promotersPct}%`}}
                    />
                    <div
                      className="h-full bg-amber-300"
                      style={{width: `${chatSummary.neutralsPct}%`}}
                    />
                    <div
                      className="h-full bg-red-400"
                      style={{width: `${chatSummary.detractorsPct}%`}}
                    />
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-2">
                {chatAgentMetrics.map((a) => {
                  const isSelected = chatAgent === a.agent;
                  const pPct = a.totalCount > 0 ? (a.promotersCount / a.totalCount) * 100 : 0;
                  const nPct = a.totalCount > 0 ? (a.neutralsCount / a.totalCount) * 100 : 0;
                  const dPct = a.totalCount > 0 ? (a.detractorsCount / a.totalCount) * 100 : 0;
                  return (
                    <button
                      key={a.agent}
                      type="button"
                      onClick={() => {
                        setChatAgent(isSelected ? 'all' : a.agent);
                        setChatPage(1);
                      }}
                      className={`block w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-teal-600 bg-teal-50/40'
                          : 'border-slate-100 bg-slate-50/40 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium text-slate-900">{a.agent}</span>
                        <span className="shrink-0 font-mono tabular-nums">
                          <span className="text-slate-600">{a.totalCount} aval. · </span>
                          <span className="text-slate-700">
                            Nota {a.avgScore !== null ? a.avgScore.toFixed(1).replace('.', ',') : '--'} ·{' '}
                          </span>
                          <span className={`font-semibold ${getNpsScoreColor(a.npsScore)}`}>
                            NPS {formatNpsScore(a.npsScore)}
                          </span>
                        </span>
                      </div>
                      <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-slate-200/70">
                        <div className="h-full bg-teal-400" style={{width: `${pPct}%`}} />
                        <div className="h-full bg-amber-300" style={{width: `${nPct}%`}} />
                        <div className="h-full bg-red-400" style={{width: `${dPct}%`}} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right Column: Canal + Tronco */}
            <div className="space-y-6 lg:col-span-5">
              <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    NPS por Canal
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Comparativo de satisfação por canal de entrada
                  </p>
                </div>
                <div className="mt-3 divide-y divide-slate-100 text-xs tabular-nums">
                  {chatChannelMetrics.map((c) => (
                    <div key={c.name} className="flex items-center justify-between py-2.5">
                      <div>
                        <span className="font-medium text-slate-800">{c.name}</span>
                        <span className="ml-2 text-slate-500">({c.totalCount})</span>
                      </div>
                      <span className={`font-mono font-semibold ${getNpsScoreColor(c.npsScore)}`}>
                        NPS {formatNpsScore(c.npsScore)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    NPS por Tronco
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Volume e pontuação por tronco / fila de atendimento
                  </p>
                </div>
                <div className="mt-3 divide-y divide-slate-100 text-xs tabular-nums">
                  {chatTrunkMetrics.map((t) => (
                    <div key={t.name} className="flex items-center justify-between py-2.5">
                      <div>
                        <span className="font-medium text-slate-800">{t.name}</span>
                        <span className="ml-2 text-slate-500">({t.totalCount})</span>
                      </div>
                      <span className={`font-mono font-semibold ${getNpsScoreColor(t.npsScore)}`}>
                        NPS {formatNpsScore(t.npsScore)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Detailed Chat Evaluations Table */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="border-b border-slate-200 p-5">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Registros Individuais de NPS Chat
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {chatFilteredRecords.length} registro(s) exibido(s)
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="px-4 py-3 whitespace-nowrap">Data</th>
                    <th className="px-3 py-3 whitespace-nowrap">Protocolo</th>
                    <th className="px-3 py-3 whitespace-nowrap">Cliente / Telefone</th>
                    <th className="px-3 py-3 whitespace-nowrap">Atendente</th>
                    <th className="px-3 py-3 whitespace-nowrap">Canal / Tronco</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">Nota</th>
                    <th className="px-3 py-3 whitespace-nowrap">Classificação</th>
                    <th className="px-4 py-3">Comentário</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 align-top tabular-nums">
                  {chatPageRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                        Nenhuma avaliação encontrada com os filtros atuais.
                      </td>
                    </tr>
                  ) : (
                    chatPageRows.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                          {row.dateDisplay}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] font-medium text-slate-900 whitespace-nowrap">
                          {row.protocol}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <div className="max-w-[160px] truncate font-medium text-slate-800">
                            {row.clientName}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">{row.phone}</div>
                        </td>
                        <td className="px-3 py-3 font-medium text-slate-800 whitespace-nowrap">
                          {row.agent}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <div className="text-slate-800">{row.channel}</div>
                          <div className="text-[11px] text-slate-500">{row.trunk}</div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {row.score !== null ? row.score : '-'}
                        </td>
                        <td className={`px-3 py-3 whitespace-nowrap ${getClassificationColor(row.classification)}`}>
                          {row.classification}
                        </td>
                        <td className="max-w-[320px] px-4 py-3 leading-relaxed text-slate-700">
                          {row.comment || <span className="text-slate-400">Sem comentário</span>}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {chatFilteredRecords.length > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600 tabular-nums">
                <span>
                  Página {chatSafePage} de {chatTotalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={chatSafePage <= 1}
                    onClick={() => setChatPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Anterior</span>
                  </button>
                  <button
                    type="button"
                    disabled={chatSafePage >= chatTotalPages}
                    onClick={() => setChatPage((p) => Math.min(chatTotalPages, p + 1))}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <span>Próxima</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 2: NPS VOICE (P1 e P2 - Imagem 2)                             */}
      {/* ===================================================================== */}
      {hasAnyWorkbook && subTab === 'voice' && !voiceWorkbook && (
        <div className="rounded-xl border border-slate-200/90 bg-white/95 p-8 text-center shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="font-display text-base font-semibold text-slate-900">
            Aba de NPS Voice (P1 e P2) não encontrada nesta planilha
          </p>
          <p className="mt-1.5 text-xs text-slate-600">
            O arquivo carregado trouxe apenas os dados de <strong>NPS Chat</strong>. Para visualizar
            o Voice também, carregue uma planilha com as duas abas (Chat e Voice).
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#006875] px-4 py-2 text-xs font-semibold text-white hover:bg-[#005560] cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Carregar Nova Planilha (.xlsx)</span>
          </button>
        </div>
      )}

      {subTab === 'voice' && voiceWorkbook && (
        <>
          {voiceWorkbook.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {voiceWorkbook.warnings.join(' · ')}
            </div>
          )}

          {/* Voice Toolbar */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5">
            <div className="flex flex-col gap-2 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    NPS Voice · Desempenho de Pesquisa P1 e P2 por Atendente
                  </h2>
                  {voiceWorkbook.isSample && (
                    <span className="text-xs font-medium text-amber-700">· Planilha de exemplo</span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  Arquivo: <strong className="font-medium text-slate-700">{voiceWorkbook.fileName}</strong>{' '}
                  (aba {voiceWorkbook.sheetName})
                </p>
              </div>
              {(voiceAgent !== 'all' || voiceQuery !== '') && (
                <button
                  type="button"
                  onClick={resetVoiceFilters}
                  className="self-start text-xs font-semibold text-[#006875] hover:underline whitespace-nowrap cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <select
                aria-label="Filtrar NPS Voice por Atendente"
                value={voiceAgent}
                onChange={(e) => setVoiceAgent(e.target.value)}
                className="max-w-[240px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-[#006875] focus:bg-white focus:outline-none"
              >
                <option value="all">Todos os atendentes ({voiceAgentOptions.length})</option>
                {voiceAgentOptions.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>

              <select
                aria-label="Ordenar resultados NPS Voice"
                value={voiceSort}
                onChange={(e) => setVoiceSort(e.target.value as VoiceSort)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-[#006875] focus:bg-white focus:outline-none"
              >
                <option value="volume_desc">Maior Volume de Respostas</option>
                <option value="p1_no_desc">Maior P1 OPERAÇÃO - Não Promotora (%)</option>
                <option value="p1_desc">Maior P1 OPERAÇÃO - Sim Detratora (%)</option>
                <option value="p2_no_desc">Maior P2 CAERN - Não Promotora (%)</option>
                <option value="p2_desc">Maior P2 CAERN - Sim Detratora (%)</option>
                <option value="name_asc">Ordem Alfabética (Atendente)</option>
              </select>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={voiceQuery}
                  onChange={(e) => setVoiceQuery(e.target.value)}
                  placeholder="Buscar código ou atendente..."
                  className="w-60 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#006875] focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* 4-Column Voice KPI Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-sky-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">P1 · OPERAÇÃO (Promotora Não)</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-sky-700 tabular-nums">
                {voiceSummary.p1NoPercent.toFixed(2).replace('.', ',')}%
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {voiceSummary.p1NoCount} Prom. (Não) · {voiceSummary.p1YesCount} Detrat. (Sim{' '}
                {voiceSummary.p1YesPercent.toFixed(2).replace('.', ',')}%) ·{' '}
                {voiceSummary.p1TotalResponses} resp.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-[#006875] bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">P2 · CAERN (Promotora Não)</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-[#006875] tabular-nums">
                {voiceSummary.p2NoPercent.toFixed(2).replace('.', ',')}%
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {voiceSummary.p2NoCount} Prom. (Não) · {voiceSummary.p2YesCount} Detrat. (Sim{' '}
                {voiceSummary.p2YesPercent.toFixed(2).replace('.', ',')}%) ·{' '}
                {voiceSummary.p2TotalResponses} resp.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-emerald-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Consolidado (P1 + P2)</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {voiceSummary.combinedApprovalPercent.toFixed(2).replace('.', ',')}% Prom.
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {(100 - voiceSummary.combinedApprovalPercent).toFixed(2).replace('.', ',')}% Detrat. ·{' '}
                {voiceSummary.p1TotalResponses + voiceSummary.p2TotalResponses} respostas totais
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-slate-400 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Maior Volume no Recorte</p>
              {(() => {
                const topVol = [...voiceFilteredRecords].sort(
                  (a, b) => b.totalResponses - a.totalResponses,
                )[0];
                return (
                  <>
                    <p className="mt-1.5 truncate font-display text-base font-semibold text-slate-900">
                      {topVol?.agent ?? 'Sem dados'}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 tabular-nums">
                      {topVol
                        ? `${topVol.totalResponses} resp. (OP ${topVol.p1NoPercent.toFixed(2).replace('.', ',')}% · CAERN ${topVol.p2NoPercent.toFixed(2).replace('.', ',')}% Prom.)`
                        : '--'}
                    </p>
                  </>
                );
              })()}
            </div>
          </div>

          {/* Visual Comparison P1 OPERAÇÃO vs P2 CAERN */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
            <div className="border-b border-slate-200 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Comparativo P1 OPERAÇÃO (Azul) × P2 CAERN (Petróleo) por Atendente
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Barras representam a taxa Promotora (Não %) e os rótulos detalham Promotora (Não) vs Detratora (Sim)
              </p>
            </div>

            <div className="mt-4 space-y-3">
              {voiceFilteredRecords.map((r) => (
                <div
                  key={r.id}
                  className="rounded-lg border border-slate-100 bg-slate-50/40 px-3.5 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-900">
                      {r.code ? (
                        <span className="mr-2 font-mono text-[11px] text-slate-500">#{r.code}</span>
                      ) : null}
                      {r.agent}
                    </span>
                    <span className="font-mono text-slate-700 tabular-nums">
                      P1 OP ({r.p1Total}): <strong className="text-sky-700">{r.p1NoPercent.toFixed(2).replace('.', ',')}% Prom.</strong> ({r.p1YesPercent.toFixed(2).replace('.', ',')}% Detrat.) ·{' '}
                      P2 CAERN ({r.p2Total}): <strong className="text-[#006875]">{r.p2NoPercent.toFixed(2).replace('.', ',')}% Prom.</strong> ({r.p2YesPercent.toFixed(2).replace('.', ',')}% Detrat.)
                    </span>
                  </div>
                  <div className="mt-2 space-y-1.5">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200/70">
                      <div
                        className="h-full rounded-full bg-sky-500"
                        style={{width: `${Math.min(100, Math.max(0, r.p1NoPercent))}%`}}
                      />
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200/70">
                      <div
                        className="h-full rounded-full bg-[#006875]"
                        style={{width: `${Math.min(100, Math.max(0, r.p2NoPercent))}%`}}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Complete Voice Table matching Image 1 (OPERAÇÃO / CAERN) */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="border-b border-slate-200 p-5">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Detalhamento Completo NPS Voice (P1 OPERAÇÃO e P2 CAERN)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {voiceFilteredRecords.length} atendente(s) exibido(s) · Sim = Detratora · Não = Promotora
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100/70 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                    <th colSpan={2} className="px-4 py-1.5" />
                    <th colSpan={5} className="border-l border-slate-200 px-3 py-1.5 text-center text-sky-700">
                      OPERAÇÃO (P1)
                    </th>
                    <th colSpan={5} className="border-l border-slate-200 px-3 py-1.5 text-center text-[#006875]">
                      CAERN (P2)
                    </th>
                    <th className="border-l border-slate-200 px-4 py-1.5" />
                  </tr>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="px-3 py-3 whitespace-nowrap">Código</th>
                    <th className="px-3 py-3 whitespace-nowrap">Atendente</th>
                    <th className="border-l border-slate-200 px-3 py-3 text-right whitespace-nowrap">P1 - Qtd. Resp.</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P1 - Sim (DETRAT.)</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P1 - Sim (%)</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P1 - Não (PROM.)</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P1 - Não (%)</th>
                    <th className="border-l border-slate-200 px-3 py-3 text-right whitespace-nowrap">P2 - Qtd. Resp.</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P2 - Sim (DETRAT.)</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P2 - Sim (%)</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P2 - Não (PROM.)</th>
                    <th className="px-3 py-3 text-right whitespace-nowrap">P2 - Não (%)</th>
                    <th className="border-l border-slate-200 px-4 py-3 text-right whitespace-nowrap">Média Prom.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {voiceFilteredRecords.length === 0 ? (
                    <tr>
                      <td colSpan={13} className="px-4 py-10 text-center font-sans text-slate-500">
                        Nenhum atendente encontrado com os filtros atuais.
                      </td>
                    </tr>
                  ) : (
                    voiceFilteredRecords.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-3 text-slate-500 whitespace-nowrap">
                          {row.code || '-'}
                        </td>
                        <td className="px-3 py-3 font-sans font-medium text-slate-900 whitespace-nowrap">
                          {row.agent}
                        </td>
                        <td className="border-l border-slate-100 px-3 py-3 text-right text-slate-800">
                          {row.p1Total}
                        </td>
                        <td className="px-3 py-3 text-right text-red-700">{row.p1YesCount}</td>
                        <td className="px-3 py-3 text-right text-red-700">
                          {row.p1YesPercent.toFixed(2).replace('.', ',')}%
                        </td>
                        <td className="px-3 py-3 text-right text-emerald-700">{row.p1NoCount}</td>
                        <td className="px-3 py-3 text-right font-semibold text-sky-700">
                          {row.p1NoPercent.toFixed(2).replace('.', ',')}%
                        </td>
                        <td className="border-l border-slate-100 px-3 py-3 text-right text-slate-800">
                          {row.p2Total}
                        </td>
                        <td className="px-3 py-3 text-right text-red-700">{row.p2YesCount}</td>
                        <td className="px-3 py-3 text-right text-red-700">
                          {row.p2YesPercent.toFixed(2).replace('.', ',')}%
                        </td>
                        <td className="px-3 py-3 text-right text-emerald-700">{row.p2NoCount}</td>
                        <td className="px-3 py-3 text-right font-semibold text-[#006875]">
                          {row.p2NoPercent.toFixed(2).replace('.', ',')}%
                        </td>
                        <td className="border-l border-slate-100 px-4 py-3 text-right font-semibold text-slate-900">
                          {row.combinedAvgApprovalPercent.toFixed(2).replace('.', ',')}%
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
