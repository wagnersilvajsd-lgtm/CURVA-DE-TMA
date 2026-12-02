import React, {useRef, useState} from 'react';
import {
  ArrowRight,
  BarChart3,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  ThumbsUp,
  Upload,
} from 'lucide-react';

interface UploadEmptyStateProps {
  onFileSelected: (file: File) => void;
  onDownloadTemplate: () => void;
  onLoadSample: () => void;
  onOpenMotives: () => void;
  onOpenNps: () => void;
  isLoading: boolean;
  errorMessage: string | null;
}

const VOICE_COLUMNS = [
  'Número',
  'Atendente',
  'Data do inicio do atendimento',
  'Data do Encerramento do atendimento',
  'Duraçãodo Atend. (ref.)',
  'Espera em Seg.',
  'Fila de Atendimento',
  'Desligamento',
  'Transf. Pesquisa',
  'UniqueID',
];

const CHAT_COLUMNS = [
  'DATA DA ENTRADA (DD/MM/YYYY HH:mm)',
  'DATA DO ENCERRAMENTO (DD/MM/YYYY HH:mm)',
  'ATENDENTE',
  'NÚMERO (Cliente)',
  'PROTOCOLO',
  'FILA DE ATENDIMENTO',
  'DESLIGAMENTO / DELIGAMENTO',
  'CHATBOT (Site do Produto / WhatsApp)',
];

export const UploadEmptyState: React.FC<UploadEmptyStateProps> = ({
  onFileSelected,
  onDownloadTemplate,
  onLoadSample,
  onOpenMotives,
  onOpenNps,
  isLoading,
  errorMessage,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  return (
    <div className="space-y-6">
      {/* Executive Overview Header Card matching reference organization */}
      <section className="rounded-2xl border border-slate-200/90 bg-white/95 px-6 py-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold text-[#006875]">
              Monitoramento Operacional e Melhoria Contínua
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-[26px] text-balance">
              Selecione um Módulo ou Carregue a Planilha
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              Acompanhe a curva de TMA e picos de fluxo, audite motivos e prazos de R.A. ou
              analise a pesquisa de satisfação NPS nos canais <strong className="font-semibold text-slate-900">Voice</strong> e{' '}
              <strong className="font-semibold text-slate-900">Chat</strong>.
            </p>
          </div>

          <div className="flex items-center divide-x divide-slate-200/90 tabular-nums shrink-0">
            <div className="pr-5">
              <p className="text-[11px] font-medium text-slate-500">Módulos</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-slate-900">3</p>
            </div>
            <div className="px-5">
              <p className="text-[11px] font-medium text-slate-500">Canais</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-slate-900">2</p>
            </div>
            <div className="pl-5">
              <p className="text-[11px] font-medium text-slate-500">Processamento</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-[#006875]">Local</p>
            </div>
          </div>
        </div>
      </section>

      {/* 3-Column Module Cards matching reference visual hierarchy */}
      <section className="grid grid-cols-1 gap-5 md:grid-cols-3">
        {/* Card 1: Curva TMA & Picos */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200/90 border-t-2 border-t-[#006875] bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div>
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#cde5e8] bg-[#eef6f7] text-[#006875]">
                <BarChart3 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Curva TMA &amp; Picos
                </h2>
                <p className="text-xs text-slate-500">Operação Voice e Chat</p>
              </div>
            </div>

            <p className="mt-3.5 text-xs leading-relaxed text-slate-600">
              Cálculo exato pelo período de início até o encerramento do atendimento, escala recomendada e média por operador.
            </p>

            <p className="mt-3 text-xs font-medium text-[#006875] tabular-nums">
              Início × Encerramento · Escala WFM · HH:MM
            </p>
          </div>

          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
              <div>
                <p className="text-[11px] text-slate-500">Abas</p>
                <p className="mt-0.5 font-mono font-bold text-slate-900">2</p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500">Visões</p>
                <p className="mt-0.5 font-mono font-bold text-slate-900">5</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-slate-500">Precisão</p>
                <p className="mt-0.5 font-mono font-bold text-[#006875]">Segundos</p>
              </div>
            </div>

            <button
              type="button"
              disabled={isLoading}
              onClick={() => inputRef.current?.click()}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#006875] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#005560] disabled:opacity-50 cursor-pointer"
            >
              <span>Carregar Planilha TMA</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Card 2: Motivos e Auditoria R.A. */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200/90 border-t-2 border-t-emerald-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div>
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700">
                <ClipboardCheck className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Motivos &amp; Auditoria R.A.
                </h2>
                <p className="text-xs text-slate-500">Regras CAERN e SLA</p>
              </div>
            </div>

            <p className="mt-3.5 text-xs leading-relaxed text-slate-600">
              Auditoria de especificações, prazos de 3/5 dias, duplicidade por matrícula e filtro por usuário.
            </p>

            <p className="mt-3 text-xs font-medium text-[#006875] tabular-nums">
              SLA 3/5d · Duplicidades · Cruzamento TMA
            </p>
          </div>

          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
              <div>
                <p className="text-[11px] text-slate-500">Scripts PDF</p>
                <p className="mt-0.5 font-mono font-bold text-slate-900">10+</p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500">Editável</p>
                <p className="mt-0.5 font-mono font-bold text-slate-900">Sim</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-slate-500">SLA Base</p>
                <p className="mt-0.5 font-mono font-bold text-emerald-700">3–5d</p>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenMotives}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#006875] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#005560] cursor-pointer"
            >
              <span>Abrir Auditoria R.A.</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Card 3: NPS Chat & Voice */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200/90 border-t-2 border-t-sky-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div>
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-sky-700">
                <ThumbsUp className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold text-slate-900">
                  NPS Chat &amp; Voice
                </h2>
                <p className="text-xs text-slate-500">Pesquisa P1 OPERAÇÃO e P2 CAERN</p>
              </div>
            </div>

            <p className="mt-3.5 text-xs leading-relaxed text-slate-600">
              Leitura unificada das abas Chat e Voice com ranking por atendente, notas e comentários.
            </p>

            <p className="mt-3 text-xs font-medium text-[#006875] tabular-nums">
              Planilha 2 Abas · P1/P2 · Exportação .xlsx
            </p>
          </div>

          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
              <div>
                <p className="text-[11px] text-slate-500">Abas</p>
                <p className="mt-0.5 font-mono font-bold text-slate-900">2</p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500">Pesquisas</p>
                <p className="mt-0.5 font-mono font-bold text-slate-900">P1·P2</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-slate-500">Formato</p>
                <p className="mt-0.5 font-mono font-bold text-sky-700">0,00%</p>
              </div>
            </div>

            <button
              type="button"
              onClick={onOpenNps}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#006875] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#005560] cursor-pointer"
            >
              <span>Abrir NPS Chat &amp; Voice</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Dropzone Container */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border bg-white/95 p-7 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors ${
          isDragging ? 'border-[#006875] bg-[#eef6f7]/70' : 'border-slate-200/90'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls,.xlsm,.csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFileSelected(file);
            e.target.value = '';
          }}
        />

        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#cde5e8] bg-[#eef6f7] text-[#006875]">
            <FileSpreadsheet className="h-6 w-6" />
          </div>

          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            {isLoading
              ? 'Processando planilha...'
              : 'Arraste sua planilha de Voice e Chat aqui ou selecione o arquivo'}
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Formatos suportados: .xlsx, .xls, .xlsm · Leitura local no navegador (nenhum dado é enviado para terceiros)
          </p>

          {errorMessage && (
            <div
              role="alert"
              className="mt-4 w-full max-w-xl rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-left text-xs font-medium text-red-800"
            >
              {errorMessage}
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={isLoading}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#006875] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#005560] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006875] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="h-4 w-4" />
              <span>Selecionar Planilha</span>
            </button>

            <button
              type="button"
              onClick={onDownloadTemplate}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-4 w-4 text-[#006875]" />
              <span>Baixar Modelo (.xlsx)</span>
            </button>

            <button
              type="button"
              onClick={onLoadSample}
              className="inline-flex items-center gap-2 rounded-lg border border-transparent px-4 py-2.5 text-sm font-semibold text-[#006875] transition-colors hover:bg-[#eef6f7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006875] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Explorar com Planilha de Exemplo</span>
            </button>
          </div>
        </div>

        {/* Clean Two-Column Expected Structure */}
        <div className="mt-8 border-t border-slate-200 pt-6">
          <p className="text-xs font-semibold text-slate-700">
            Estrutura esperada nas duas abas da planilha de TMA
          </p>
          <div className="mt-4 grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <div className="flex items-baseline justify-between border-b border-slate-200 pb-2">
                <h3 className="font-display text-sm font-semibold text-slate-900">1ª Aba: VOICE</h3>
                <span className="text-xs text-slate-500">{VOICE_COLUMNS.length} colunas</span>
              </div>
              <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-slate-600">
                {VOICE_COLUMNS.map((col, idx) => (
                  <li key={col} className="truncate font-mono text-[11px] text-slate-700">
                    {idx + 1}. {col}
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <div className="flex items-baseline justify-between border-b border-slate-200 pb-2">
                <h3 className="font-display text-sm font-semibold text-slate-900">2ª Aba: CHAT</h3>
                <span className="text-xs text-slate-500">{CHAT_COLUMNS.length} colunas</span>
              </div>
              <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-slate-600">
                {CHAT_COLUMNS.map((col, idx) => (
                  <li key={col} className="truncate font-mono text-[11px] text-slate-700">
                    {idx + 1}. {col}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
