import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  cloneDefaultRaScripts,
  normalizeRaSpecText,
  RA_GENERAL_ERROR_RULES,
} from '../data/raScripts';
import type {AttendanceRecord} from '../types/operations';
import type {RaParsedWorkbook, RaScriptParameter} from '../types/ra';
import {formatTma, formatTmaBoth, formatTmaDecimalMinutes} from '../utils/analytics';
import {
  computeRaMotiveMetrics,
  computeRaTmaCrossAnalysis,
  downloadRaTemplateWorkbook,
  exportRaAuditReport,
  exportRaScriptsWorkbook,
  generateSampleRaWorkbook,
  parseKeywordsInput,
  parseRaScriptsWorkbook,
  parseRaSpreadsheetFile,
  reAuditRaRecords,
} from '../utils/raAudit';

interface RaMotivesViewProps {
  raWorkbook: RaParsedWorkbook | null;
  onChangeWorkbook: (wb: RaParsedWorkbook | null) => void;
  tmaRecords: AttendanceRecord[];
}

type RaSubTab = 'audit' | 'cross-tma' | 'parameters';
type AuditFilter = 'all' | 'errors' | 'overdue' | 'duplicates' | 'compliant';

interface ScriptFormState {
  id: string;
  title: string;
  requestType: string;
  specification: string;
  standardObservation: string;
  unit: string;
  deadline: string;
  deadlineDays: string;
  deadlineBusinessDays: boolean;
  mustCloseRa: boolean;
  requiresOs: boolean;
  waterMustBeConnected: boolean;
  enabled: boolean;
  keywordsText: string;
  notesText: string;
  isCustom: boolean;
}

const STORAGE_SCRIPTS_KEY = 'monitor_tma_ra_scripts_v1';

const EXPECTED_RA_COLUMNS = [
  'Observacao (descrição do contato)',
  'Especificacao (R.A. aberta)',
  'Data de Atendimento',
  'Data de Encerramento',
  'Situacao',
  'Numero do RA',
  'Matricula',
  'Cliente',
  'Perfil do Imovel',
  'Usuario (Operador / Atendente)',
];

const PAGE_SIZE = 20;

function loadStoredScripts(): RaScriptParameter[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_SCRIPTS_KEY);
    if (!raw) return cloneDefaultRaScripts();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((item) => ({
        ...item,
        deadlineDays: typeof item.deadlineDays === 'number' ? item.deadlineDays : 3,
        deadlineBusinessDays: Boolean(item.deadlineBusinessDays),
        enabled: item.enabled !== false,
        notes: Array.isArray(item.notes) ? item.notes : [],
        requiredAnyKeywords: Array.isArray(item.requiredAnyKeywords)
          ? item.requiredAnyKeywords
          : [],
      }));
    }
  } catch {
    // Fallback to PDF defaults
  }
  return cloneDefaultRaScripts();
}

function scriptToForm(script?: RaScriptParameter): ScriptFormState {
  if (!script) {
    return {
      id: '',
      title: '',
      requestType: '',
      specification: '',
      standardObservation: '(NOME DO CLIENTE,TELEFONE DO CLIENTE) RELATO DO ATENDIMENTO.',
      unit: 'TRAMITAÇÃO AUTOMÁTICA',
      deadline: '3 DIAS',
      deadlineDays: '3',
      deadlineBusinessDays: false,
      mustCloseRa: false,
      requiresOs: true,
      waterMustBeConnected: false,
      enabled: true,
      keywordsText: '',
      notesText: '',
      isCustom: true,
    };
  }
  return {
    id: script.id,
    title: script.title,
    requestType: script.requestType,
    specification: script.specification,
    standardObservation: script.standardObservation,
    unit: script.unit,
    deadline: script.deadline,
    deadlineDays: String(script.deadlineDays),
    deadlineBusinessDays: script.deadlineBusinessDays,
    mustCloseRa: script.mustCloseRa,
    requiresOs: script.requiresOs,
    waterMustBeConnected: script.waterMustBeConnected,
    enabled: script.enabled,
    keywordsText: script.requiredAnyKeywords.map((g) => g.join(', ')).join(' ; '),
    notesText: script.notes.join('\n'),
    isCustom: Boolean(script.isCustom),
  };
}

export const RaMotivesView: React.FC<RaMotivesViewProps> = ({
  raWorkbook,
  onChangeWorkbook,
  tmaRecords,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const scriptsImportRef = useRef<HTMLInputElement>(null);

  const [subTab, setSubTab] = useState<RaSubTab>('audit');
  const [scripts, setScripts] = useState<RaScriptParameter[]>(() => loadStoredScripts());
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [paramMessage, setParamMessage] = useState<string | null>(null);

  // Script Editor State
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [formState, setFormState] = useState<ScriptFormState>(() => scriptToForm());

  // Audit Filters
  const [selectedSpec, setSelectedSpec] = useState<string>('all');
  const [selectedAgent, setSelectedAgent] = useState<string>('all');
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const [dateStart, setDateStart] = useState<string>('');
  const [dateEnd, setDateEnd] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [page, setPage] = useState(1);

  // Persist scripts to localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_SCRIPTS_KEY, JSON.stringify(scripts));
    } catch {
      // Ignore quota errors
    }
  }, [scripts]);

  const applyUpdatedScripts = (nextScripts: RaScriptParameter[]) => {
    setScripts(nextScripts);
    if (raWorkbook) {
      const updatedRecords = reAuditRaRecords(raWorkbook.records, nextScripts);
      onChangeWorkbook({
        ...raWorkbook,
        records: updatedRecords,
      });
    }
  };

  const resetFilters = () => {
    setSelectedSpec('all');
    setSelectedAgent('all');
    setAuditFilter('all');
    setDateStart('');
    setDateEnd('');
    setQuery('');
    setPage(1);
  };

  const handleFileUpload = async (file: File) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const parsed = await parseRaSpreadsheetFile(file, scripts);
      onChangeWorkbook(parsed);
      resetFilters();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível ler a planilha de R.A. Verifique o formato (.xlsx / .xls / .csv).',
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadSample = () => {
    setErrorMsg(null);
    onChangeWorkbook(generateSampleRaWorkbook(scripts));
    resetFilters();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileUpload(file);
  };

  const handleImportScriptsFile = async (file: File) => {
    setParamMessage(null);
    try {
      const imported = await parseRaScriptsWorkbook(file);
      applyUpdatedScripts(imported);
      setParamMessage(`${imported.length} parâmetro(s) importado(s) de "${file.name}".`);
    } catch (err) {
      setParamMessage(
        err instanceof Error ? err.message : 'Falha ao importar tabela de parâmetros.',
      );
    }
  };

  const handleOpenNewScript = () => {
    setEditingScriptId(null);
    setFormState(scriptToForm());
    setIsEditorOpen(true);
    setParamMessage(null);
  };

  const handleOpenEditScript = (script: RaScriptParameter) => {
    setEditingScriptId(script.id);
    setFormState(scriptToForm(script));
    setIsEditorOpen(true);
    setParamMessage(null);
  };

  const handleSaveScriptForm = (e: React.FormEvent) => {
    e.preventDefault();
    const title = formState.title.trim();
    const specification = formState.specification.trim();
    if (!title || !specification) {
      setParamMessage('Informe ao menos o Título da Situação e a Especificação oficial.');
      return;
    }

    const parsedDays = Number(formState.deadlineDays);
    const deadlineDays = Number.isFinite(parsedDays) && parsedDays >= 0 ? parsedDays : 3;
    const nextScript: RaScriptParameter = {
      id: editingScriptId || `custom-${Date.now()}`,
      title,
      requestType: formState.requestType.trim() || 'PERSONALIZADO',
      specification,
      normalizedSpec: normalizeRaSpecText(specification),
      standardObservation:
        formState.standardObservation.trim() ||
        '(NOME DO CLIENTE,TELEFONE DO CLIENTE) RELATO DO ATENDIMENTO.',
      unit: formState.unit.trim() || 'TRAMITAÇÃO AUTOMÁTICA',
      deadline:
        formState.deadline.trim() ||
        (deadlineDays === 0 ? 'Encerramento imediato' : `${deadlineDays} DIAS`),
      deadlineDays,
      deadlineBusinessDays: formState.deadlineBusinessDays,
      mustCloseRa: formState.mustCloseRa,
      requiresOs: formState.requiresOs,
      waterMustBeConnected: formState.waterMustBeConnected,
      enabled: formState.enabled,
      isCustom: editingScriptId ? formState.isCustom : true,
      notes: formState.notesText
        .split('\n')
        .map((n) => n.trim())
        .filter(Boolean),
      requiredAnyKeywords: parseKeywordsInput(formState.keywordsText),
    };

    const nextScripts = editingScriptId
      ? scripts.map((s) => (s.id === editingScriptId ? nextScript : s))
      : [...scripts, nextScript];

    applyUpdatedScripts(nextScripts);
    setIsEditorOpen(false);
    setEditingScriptId(null);
    setParamMessage(
      editingScriptId
        ? `Regra "${nextScript.title}" atualizada e auditoria recalculada.`
        : `Nova regra "${nextScript.title}" adicionada e aplicada à auditoria.`,
    );
  };

  const handleToggleScript = (id: string) => {
    const nextScripts = scripts.map((s) => (s.id === id ? {...s, enabled: !s.enabled} : s));
    applyUpdatedScripts(nextScripts);
  };

  const handleDeleteScript = (id: string) => {
    const nextScripts = scripts.filter((s) => s.id !== id);
    applyUpdatedScripts(nextScripts);
    setParamMessage('Regra removida dos parâmetros ativos.');
  };

  const handleRestoreDefaultScripts = () => {
    const defaults = cloneDefaultRaScripts();
    applyUpdatedScripts(defaults);
    setIsEditorOpen(false);
    setEditingScriptId(null);
    setParamMessage('Parâmetros originais do PDF restaurados (10 scripts oficiais).');
  };

  // Resolve agent from R.A. sheet or direct TMA match (protocol / phone+date) when sheet omits Usuario
  const resolvedRecords = useMemo(() => {
    if (!raWorkbook) return [];
    if (tmaRecords.length === 0) return raWorkbook.records;

    const needsFallback = raWorkbook.records.some(
      (r) => !r.agent || r.agent === 'Não informado' || r.agent === 'Exemplo',
    );
    if (!needsFallback) return raWorkbook.records;

    const agentByProtocol = new Map<string, string>();
    const agentByPhoneAndDate = new Map<string, string>();
    const agentByPhone = new Map<string, string>();

    for (const t of tmaRecords) {
      if (!t.agent || t.agent === 'Não informado') continue;
      const proto = String(t.protocol ?? '').replace(/\W/g, '').toUpperCase();
      if (proto && proto !== '-' && proto.length >= 4 && !agentByProtocol.has(proto)) {
        agentByProtocol.set(proto, t.agent);
      }
      const phoneMatches = String(t.customerNumber ?? '').match(/(?:\d[\s\-\(\)\.]*){8,13}/g) ?? [];
      for (const m of phoneMatches) {
        const digits = m.replace(/\D/g, '');
        if (digits.length >= 8 && digits.length <= 13) {
          const tail = digits.slice(-8);
          if (!agentByPhone.has(tail)) agentByPhone.set(tail, t.agent);
          if (t.attendanceDate && t.attendanceDate !== 'Sem data') {
            const key = `${tail}|${t.attendanceDate}`;
            if (!agentByPhoneAndDate.has(key)) agentByPhoneAndDate.set(key, t.agent);
          }
        }
      }
    }

    return raWorkbook.records.map((r) => {
      if (r.agent && r.agent !== 'Não informado' && r.agent !== 'Exemplo') return r;
      const raProto = r.raNumber.replace(/\W/g, '').toUpperCase();
      let matched = raProto ? agentByProtocol.get(raProto) : undefined;
      if (!matched) {
        const obsPhones = r.observation.match(/(?:\d[\s\-\(\)\.]*){8,13}/g) ?? [];
        for (const m of obsPhones) {
          const digits = m.replace(/\D/g, '');
          if (digits.length >= 8 && digits.length <= 13) {
            const tail = digits.slice(-8);
            matched =
              (r.attendanceDateIso && r.attendanceDateIso !== 'Sem data'
                ? agentByPhoneAndDate.get(`${tail}|${r.attendanceDateIso}`)
                : undefined) ?? agentByPhone.get(tail);
            if (matched) break;
          }
        }
      }
      return matched ? {...r, agent: matched} : r;
    });
  }, [raWorkbook, tmaRecords]);

  // Date, user & search base records
  const dateAndQueryScoped = useMemo(() => {
    const q = query.trim().toLowerCase();
    return resolvedRecords.filter((r) => {
      if (selectedAgent !== 'all' && r.agent !== selectedAgent) return false;
      if (dateStart || dateEnd) {
        if (!r.attendanceDateIso || r.attendanceDateIso === 'Sem data') return false;
        if (dateStart && r.attendanceDateIso < dateStart) return false;
        if (dateEnd && r.attendanceDateIso > dateEnd) return false;
      }
      if (q) {
        const hit =
          r.raNumber.toLowerCase().includes(q) ||
          r.agent.toLowerCase().includes(q) ||
          r.registration.toLowerCase().includes(q) ||
          r.clientName.toLowerCase().includes(q) ||
          r.specification.toLowerCase().includes(q) ||
          r.observation.toLowerCase().includes(q) ||
          r.issues.some((i) => i.message.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [resolvedRecords, selectedAgent, dateStart, dateEnd, query]);

  const specOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of resolvedRecords) {
      if (r.specification) set.add(r.specification);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [resolvedRecords]);

  const agentOptions = useMemo(() => {
    const map = new Map<string, {count: number; errorCount: number}>();
    for (const r of resolvedRecords) {
      const name = r.agent || 'Não informado';
      const cur = map.get(name) ?? {count: 0, errorCount: 0};
      cur.count += 1;
      if (!r.isCompliant) cur.errorCount += 1;
      map.set(name, cur);
    }
    return Array.from(map.entries())
      .map(([name, info]) => ({name, ...info}))
      .sort((a, b) => {
        if (a.name === 'Não informado') return 1;
        if (b.name === 'Não informado') return -1;
        return a.name.localeCompare(b.name, 'pt-BR');
      });
  }, [resolvedRecords]);

  const motives = useMemo(() => computeRaMotiveMetrics(dateAndQueryScoped), [dateAndQueryScoped]);

  const crossAnalysis = useMemo(() => {
    if (!raWorkbook || tmaRecords.length === 0) return null;
    return computeRaTmaCrossAnalysis(dateAndQueryScoped, tmaRecords);
  }, [raWorkbook, dateAndQueryScoped, tmaRecords]);

  const filteredRecords = useMemo(() => {
    return dateAndQueryScoped.filter((r) => {
      if (selectedSpec !== 'all' && r.specification !== selectedSpec) return false;
      if (auditFilter === 'errors' && r.isCompliant) return false;
      if (auditFilter === 'overdue' && !r.isOverdue) return false;
      if (auditFilter === 'duplicates' && !r.isDuplicateRegistration) return false;
      if (auditFilter === 'compliant' && !r.isCompliant) return false;
      return true;
    });
  }, [dateAndQueryScoped, selectedSpec, auditFilter]);

  const stats = useMemo(() => {
    const src = dateAndQueryScoped;
    const total = src.length;
    const errorRecords = src.filter((r) => !r.isCompliant);
    const overdueCount = src.filter((r) => r.isOverdue).length;
    const duplicateCount = src.filter((r) => r.isDuplicateRegistration).length;
    const compliantCount = total - errorRecords.length;
    const compliancePct = total > 0 ? (compliantCount / total) * 100 : 0;
    const errorPct = total > 0 ? (errorRecords.length / total) * 100 : 0;

    const categoryCounts = new Map<string, number>();
    for (const r of errorRecords) {
      for (const issue of r.issues) {
        categoryCounts.set(issue.categoryLabel, (categoryCounts.get(issue.categoryLabel) ?? 0) + 1);
      }
    }
    const topErrorCategories = Array.from(categoryCounts.entries())
      .map(([label, count]) => ({label, count}))
      .sort((a, b) => b.count - a.count);

    const profileMap = new Map<string, number>();
    for (const r of src) {
      profileMap.set(r.propertyProfile, (profileMap.get(r.propertyProfile) ?? 0) + 1);
    }
    const profiles = Array.from(profileMap.entries())
      .map(([name, count]) => ({
        name,
        count,
        pct: total > 0 ? (count / total) * 100 : 0,
      }))
      .sort((a, b) => b.count - a.count);

    return {
      total,
      errorCount: errorRecords.length,
      overdueCount,
      duplicateCount,
      compliantCount,
      compliancePct,
      errorPct,
      topErrorCategories,
      profiles,
    };
  }, [dateAndQueryScoped]);

  const activeScriptsCount = scripts.filter((s) => s.enabled).length;
  const maxMotiveCount = Math.max(1, ...motives.map((m) => m.totalCount));
  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredRecords.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="space-y-6">
      {/* Hidden File Inputs */}
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.xlsm,.csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFileUpload(file);
          e.target.value = '';
        }}
      />
      <input
        ref={scriptsImportRef}
        type="file"
        accept=".xlsx,.xls,.xlsm,.csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImportScriptsFile(file);
          e.target.value = '';
        }}
      />

      {/* Module Workspace Header & Sub-Tabs */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-white/95 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'audit'
                ? 'bg-white text-[#006875] shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Fluxo e Auditoria R.A.</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('cross-tma')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'cross-tma'
                ? 'bg-white text-[#006875] shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Cruzamento R.A. × TMA</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('parameters')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              subTab === 'parameters'
                ? 'bg-white text-[#006875] shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Parâmetros Editáveis ({activeScriptsCount}/{scripts.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {raWorkbook && (
            <button
              type="button"
              onClick={() => exportRaAuditReport(filteredRecords, motives, scripts, crossAnalysis)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#006875]" />
              <span>Exportar Auditoria (.xlsx)</span>
            </button>
          )}
          <button
            type="button"
            disabled={isLoading}
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#006875] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#005560] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{raWorkbook ? 'Nova Planilha R.A.' : 'Carregar Planilha R.A.'}</span>
          </button>
          {raWorkbook && (
            <button
              type="button"
              onClick={() => {
                onChangeWorkbook(null);
                resetFilters();
              }}
              aria-label="Limpar planilha de R.A."
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* SUB-TAB 3: EDITABLE PARAMETERS */}
      {subTab === 'parameters' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Parâmetros Editáveis de Auditoria R.A. (Base PDF + Regras Customizadas)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Adicione, edite, desative ou importe scripts e palavras-chave obrigatórias direto na tela. Alterações recalculam a planilha carregada imediatamente.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenNewScript}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#006875] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#005560] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Novo Script / Regra</span>
                </button>

                <button
                  type="button"
                  onClick={() => scriptsImportRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5 text-[#006875]" />
                  <span>Importar Tabela (.xlsx)</span>
                </button>

                <button
                  type="button"
                  onClick={() => exportRaScriptsWorkbook(scripts)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-[#006875]" />
                  <span>Exportar Parâmetros (.xlsx)</span>
                </button>

                <button
                  type="button"
                  onClick={handleRestoreDefaultScripts}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Restaurar Padrão PDF</span>
                </button>
              </div>
            </div>

            {paramMessage && (
              <div className="mt-4 rounded-lg border border-[#cde5e8] bg-[#eef6f7] px-4 py-2.5 text-xs font-medium text-[#004c56]">
                {paramMessage}
              </div>
            )}

            {/* Inline Create / Edit Script Form */}
            {isEditorOpen && (
              <form
                onSubmit={handleSaveScriptForm}
                className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5"
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    {editingScriptId ? 'Editar Parâmetro de Script' : 'Adicionar Novo Script / Especificação'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setIsEditorOpen(false)}
                    className="rounded-md p-1 text-slate-500 hover:bg-slate-200/70 cursor-pointer"
                    aria-label="Fechar formulário"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Situação / Nome do Script
                    </label>
                    <input
                      type="text"
                      required
                      value={formState.title}
                      onChange={(e) => setFormState({...formState, title: e.target.value})}
                      placeholder="Ex.: Ligação Clandestina / Religação"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Especificação Oficial (Planilha R.A.)
                    </label>
                    <input
                      type="text"
                      required
                      value={formState.specification}
                      onChange={(e) => setFormState({...formState, specification: e.target.value})}
                      placeholder="Ex.: RELIGACAO DE AGUA NO RAMAL"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Tipo de Solicitação
                    </label>
                    <input
                      type="text"
                      value={formState.requestType}
                      onChange={(e) => setFormState({...formState, requestType: e.target.value})}
                      placeholder="Ex.: SERVIÇOS DE RAMAL DE AGUA"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">Unidade</label>
                    <input
                      type="text"
                      value={formState.unit}
                      onChange={(e) => setFormState({...formState, unit: e.target.value})}
                      placeholder="TRAMITAÇÃO AUTOMÁTICA ou 1000304"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Texto do Prazo (ex.: 3 DIAS ÚTEIS)
                    </label>
                    <input
                      type="text"
                      value={formState.deadline}
                      onChange={(e) => setFormState({...formState, deadline: e.target.value})}
                      placeholder="3 DIAS"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Limite Numérico SLA (dias · 0 = imediato)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={formState.deadlineDays}
                      onChange={(e) => setFormState({...formState, deadlineDays: e.target.value})}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 tabular-nums focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div className="md:col-span-2 lg:col-span-3">
                    <label className="block text-xs font-medium text-slate-700">
                      Script de Observação Padrão
                    </label>
                    <input
                      type="text"
                      value={formState.standardObservation}
                      onChange={(e) =>
                        setFormState({...formState, standardObservation: e.target.value})
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div className="md:col-span-2 lg:col-span-2">
                    <label className="block text-xs font-medium text-slate-700">
                      Palavras-chave obrigatórias (separe grupos por ";" e sinônimos por ",")
                    </label>
                    <input
                      type="text"
                      value={formState.keywordsText}
                      onChange={(e) => setFormState({...formState, keywordsText: e.target.value})}
                      placeholder="Ex.: VAZAMENTO, VAZANDO ; HIDROMETRO, CAVALETE"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Observações / Regras (1 por linha)
                    </label>
                    <textarea
                      rows={2}
                      value={formState.notesText}
                      onChange={(e) => setFormState({...formState, notesText: e.target.value})}
                      placeholder="Ex.: É necessário gerar OS."
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-[#006875] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formState.deadlineBusinessDays}
                        onChange={(e) =>
                          setFormState({...formState, deadlineBusinessDays: e.target.checked})
                        }
                        className="rounded border-slate-300 text-[#006875] focus:ring-[#006875] accent-[#006875]"
                      />
                      <span>Contar SLA em dias úteis</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formState.mustCloseRa}
                        onChange={(e) => setFormState({...formState, mustCloseRa: e.target.checked})}
                        className="rounded border-slate-300 text-[#006875] focus:ring-[#006875] accent-[#006875]"
                      />
                      <span>Exige encerrar RA</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formState.requiresOs}
                        onChange={(e) => setFormState({...formState, requiresOs: e.target.checked})}
                        className="rounded border-slate-300 text-[#006875] focus:ring-[#006875] accent-[#006875]"
                      />
                      <span>Gera OS</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formState.enabled}
                        onChange={(e) => setFormState({...formState, enabled: e.target.checked})}
                        className="rounded border-slate-300 text-[#006875] focus:ring-[#006875] accent-[#006875]"
                      />
                      <span>Regra ativa</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsEditorOpen(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#006875] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#005560] cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>Salvar Regra</span>
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Configured Scripts Table */}
            <div className="mt-5 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="px-3 py-2.5 whitespace-nowrap">Estado</th>
                    <th className="px-3 py-2.5">Situação / Especificação</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">SLA / Unidade</th>
                    <th className="px-3 py-2.5">Script Padrão &amp; Palavras-chave</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 align-top">
                  {scripts.map((p) => (
                    <tr
                      key={p.id}
                      className={p.enabled ? 'hover:bg-slate-50/70' : 'bg-slate-50/60 opacity-60'}
                    >
                      <td className="px-3 py-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleScript(p.id)}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                            p.enabled
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-100'
                          }`}
                        >
                          {p.enabled ? 'Ativo' : 'Inativo'}
                        </button>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-slate-900">
                          {p.title}
                          {p.isCustom && (
                            <span className="ml-1.5 text-[11px] font-normal text-[#006875]">
                              · Customizado
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#006875]">
                          {p.specification}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">{p.requestType}</div>
                      </td>
                      <td className="px-3 py-3 font-mono text-[11px] text-slate-700 whitespace-nowrap tabular-nums">
                        <div className="font-semibold text-slate-900">
                          {p.deadlineDays === 0
                            ? 'Imediato (0d)'
                            : `${p.deadlineDays} ${p.deadlineBusinessDays ? 'dias úteis' : 'dias'}`}
                        </div>
                        <div className="font-sans text-slate-500">{p.unit}</div>
                        <div className="font-sans text-slate-500">
                          {p.mustCloseRa ? 'Encerrar RA' : p.requiresOs ? 'Gera OS' : 'Sem OS'}
                        </div>
                      </td>
                      <td className="max-w-[380px] px-3 py-3 text-slate-700">
                        <p className="leading-snug">{p.standardObservation}</p>
                        {p.requiredAnyKeywords.length > 0 && (
                          <p className="mt-1 font-mono text-[11px] text-slate-500">
                            Chaves:{' '}
                            {p.requiredAnyKeywords
                              .map((g) => `[${g.slice(0, 4).join('/')}${g.length > 4 ? '...' : ''}]`)
                              .join(' + ')}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenEditScript(p)}
                            aria-label={`Editar ${p.title}`}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Editar</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteScript(p.id)}
                            aria-label={`Excluir ${p.title}`}
                            className="inline-flex items-center rounded-md border border-slate-200 p-1 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: CRUZAMENTO MOTIVO DE R.A. × TMA */}
      {subTab === 'cross-tma' && (
        <div className="space-y-6">
          {!raWorkbook || tmaRecords.length === 0 ? (
            <div className="rounded-xl border border-slate-200/90 bg-white/95 p-8 text-center shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-[#cde5e8] bg-[#eef6f7] text-[#006875]">
                <Activity className="h-6 w-6" />
              </div>
              <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
                Cruzamento Motivo de R.A. × TMA (Voice e Chat)
              </h2>
              <p className="mx-auto mt-1.5 max-w-xl text-xs leading-relaxed text-slate-600">
                Para identificar quais especificações de R.A. (ex.: Falta de Água ou Vazamento)
                elevam o TMA e geram maior taxa de recontato, mantenha as duas planilhas carregadas
                simultaneamente: a planilha de{' '}
                <strong className="font-semibold text-slate-800">Voice/Chat (TMA)</strong> e a
                planilha externa de <strong className="font-semibold text-slate-800">R.A.s</strong>.
              </p>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-4 text-xs text-slate-600">
                <span className={tmaRecords.length > 0 ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                  {tmaRecords.length > 0
                    ? `Planilha Voice/Chat carregada (${tmaRecords.length} atendimentos)`
                    : 'Planilha Voice/Chat (TMA) ainda não carregada — use "Carregar Planilha" no topo'}
                </span>
                <span aria-hidden="true">·</span>
                <span className={raWorkbook ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                  {raWorkbook
                    ? `Planilha R.A. carregada (${raWorkbook.records.length} registros)`
                    : 'Planilha R.A. ainda não carregada'}
                </span>
              </div>

              {!raWorkbook && (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#006875] px-4 py-2 text-xs font-semibold text-white hover:bg-[#005560] cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Carregar Planilha R.A.</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadSample}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-[#006875] hover:bg-[#eef6f7] cursor-pointer"
                  >
                    Carregar Exemplo R.A.
                  </button>
                </div>
              )}
            </div>
          ) : crossAnalysis ? (
            <>
              {/* 4-Column Cross KPIs */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-[#006875] bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <p className="text-xs font-medium text-slate-500">TMA Geral da Operação</p>
                  <p className="mt-1.5 flex items-baseline gap-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                    <span>{formatTma(crossAnalysis.overallTmaSeconds)}</span>
                    <span className="text-sm font-medium text-slate-500">
                      ({formatTmaDecimalMinutes(crossAnalysis.overallTmaSeconds)})
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-slate-500 tabular-nums">
                    Base de {crossAnalysis.totalTmaRecords} atendimentos Voice + Chat
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-amber-500 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <p className="text-xs font-medium text-slate-500">Motivo com Maior TMA</p>
                  {(() => {
                    const topTma = crossAnalysis.metrics.find((m) => m.matchedContactsCount > 0);
                    return (
                      <>
                        <p
                          className="mt-1.5 truncate font-display text-sm font-semibold text-slate-900"
                          title={topTma?.specification}
                        >
                          {topTma?.specification ?? 'Sem correspondência'}
                        </p>
                        <p className="mt-1 font-mono text-xs font-semibold text-amber-700 tabular-nums">
                          {topTma ? formatTmaBoth(topTma.avgTmaSeconds) : '--'}
                        </p>
                      </>
                    );
                  })()}
                </div>

                <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-red-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <p className="text-xs font-medium text-slate-500">Maior Pico de Recontato</p>
                  {(() => {
                    const topRecontact = [...crossAnalysis.metrics].sort(
                      (a, b) => b.recontactRatePercent - a.recontactRatePercent || b.raCount - a.raCount,
                    )[0];
                    return (
                      <>
                        <p
                          className="mt-1.5 truncate font-display text-sm font-semibold text-slate-900"
                          title={topRecontact?.specification}
                        >
                          {topRecontact?.specification ?? 'Sem dados'}
                        </p>
                        <p className="mt-1 font-mono text-xs font-semibold text-red-700 tabular-nums">
                          {topRecontact
                            ? `${topRecontact.recontactRatePercent.toFixed(1)}% de recontato`
                            : '--'}
                        </p>
                      </>
                    );
                  })()}
                </div>

                <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-emerald-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <p className="text-xs font-medium text-slate-500">R.A.s Cruzadas com TMA</p>
                  <p className="mt-1.5 font-mono text-2xl font-semibold text-[#006875] tabular-nums">
                    {crossAnalysis.totalMatchedRaCount} / {crossAnalysis.totalRaCount}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 tabular-nums">
                    {crossAnalysis.directMatchCount} vínculo(s) direto(s) por protocolo/telefone
                  </p>
                </div>
              </div>

              {/* Cross-Analysis Table */}
              <div className="rounded-xl border border-slate-200/90 bg-white/95 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <div className="border-b border-slate-200 p-5">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Impacto dos Motivos de R.A. no TMA (Voice / Chat) e Recontato
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Cruzamento por Número do RA/Protocolo, Telefone extraído da Observação + Data ou janela horária/operador · Duração apurada por Data da Entrada × Data do Encerramento
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                        <th className="px-4 py-3">Motivo / Especificação (R.A.)</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">R.A.s</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">Contatos TMA</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">TMA Médio</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">TMA Voice</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">TMA Chat</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">Desvio vs Geral</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">Recontato</th>
                        <th className="px-3 py-3 text-right whitespace-nowrap">Pico</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {crossAnalysis.metrics.map((m) => {
                        const isAboveOverall = m.tmaDeltaVsOverallSeconds > 0;
                        return (
                          <tr key={m.specification} className="hover:bg-slate-50/70">
                            <td className="max-w-[260px] px-4 py-3 font-medium text-slate-900">
                              <div className="truncate" title={m.specification}>
                                {m.specification}
                              </div>
                              <div className="mt-0.5 text-[11px] font-normal text-slate-500">
                                {m.directMatchesCount} direto(s) · {m.correlatedMatchesCount} correlacionado(s)
                              </div>
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-slate-800">
                              {m.raCount}
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-slate-700">
                              {m.matchedContactsCount} ({m.voiceContactsCount}V / {m.chatContactsCount}C)
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {m.matchedContactsCount > 0 ? formatTmaBoth(m.avgTmaSeconds) : '--'}
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-sky-700 whitespace-nowrap">
                              {m.voiceContactsCount > 0 ? formatTmaBoth(m.voiceTmaSeconds) : '--'}
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-[#006875] whitespace-nowrap">
                              {m.chatContactsCount > 0 ? formatTmaBoth(m.chatTmaSeconds) : '--'}
                            </td>
                            <td
                              className={`px-3 py-3 text-right font-mono font-semibold whitespace-nowrap ${
                                m.matchedContactsCount === 0
                                  ? 'text-slate-400'
                                  : isAboveOverall
                                    ? 'text-red-700'
                                    : 'text-teal-700'
                              }`}
                            >
                              {m.matchedContactsCount === 0
                                ? '--'
                                : `${isAboveOverall ? '+' : '-'}${formatTma(Math.abs(m.tmaDeltaVsOverallSeconds))}`}
                            </td>
                            <td
                              className={`px-3 py-3 text-right font-mono font-semibold whitespace-nowrap ${
                                m.recontactRatePercent >= 30
                                  ? 'text-red-700'
                                  : m.recontactRatePercent > 0
                                    ? 'text-amber-700'
                                    : 'text-slate-600'
                              }`}
                            >
                              {m.recontactRatePercent.toFixed(1)}%
                            </td>
                            <td className="px-3 py-3 text-right font-mono text-slate-700 whitespace-nowrap">
                              {m.peakHourLabel}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* SUB-TAB 1: FLUXO E AUDITORIA R.A. */}
      {subTab === 'audit' && !raWorkbook && (
        <div className="space-y-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-xl border border-t-2 border-t-[#006875] bg-white/95 p-8 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors ${
              isDragging ? 'border-[#006875] bg-[#eef6f7]/70' : 'border-slate-200/90'
            }`}
          >
            <div className="flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#cde5e8] bg-[#eef6f7] text-[#006875]">
                <FileSpreadsheet className="h-6 w-6" />
              </div>

              <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
                {isLoading
                  ? 'Auditando planilha de R.A. com os parâmetros do PDF...'
                  : 'Fluxo de Motivos de Atendimento, Prazos SLA e Auditoria de R.A.'}
              </h2>
              <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-slate-600">
                Carregue sua planilha externa de R.A.s (com as colunas{' '}
                <strong className="font-semibold text-slate-800">Especificacao</strong>,{' '}
                <strong className="font-semibold text-slate-800">Observacao</strong>,{' '}
                <strong className="font-semibold text-slate-800">Matricula</strong> e{' '}
                <strong className="font-semibold text-slate-800">Datas</strong>) para auditar erros
                de script, prazos SLA (3/5 dias) e duplicidades em sequência.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mt-4 w-full max-w-xl rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-left text-xs font-medium text-red-800"
                >
                  {errorMsg}
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#006875] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#005560] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="h-4 w-4" />
                  <span>Carregar Planilha de R.A.</span>
                </button>

                <button
                  type="button"
                  onClick={downloadRaTemplateWorkbook}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Download className="h-4 w-4 text-[#006875]" />
                  <span>Baixar Modelo R.A. (.xlsx)</span>
                </button>

                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="inline-flex items-center gap-2 rounded-lg border border-transparent px-4 py-2.5 text-sm font-semibold text-[#006875] transition-colors hover:bg-[#eef6f7] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Explorar com Exemplo R.A.</span>
                </button>
              </div>
            </div>

            <div className="mt-8 border-t border-slate-200 pt-6">
              <p className="text-xs font-semibold text-slate-700">
                Colunas reconhecidas na planilha externa de R.A.
              </p>
              <ul className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {EXPECTED_RA_COLUMNS.map((col, idx) => (
                  <li key={col} className="truncate font-mono text-[11px] text-slate-700">
                    {idx + 1}. {col}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-[#006875]" />
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Parâmetros Ativos ({activeScriptsCount} de {scripts.length} scripts)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSubTab('parameters')}
                className="text-xs font-semibold text-[#006875] hover:underline cursor-pointer"
              >
                Editar Parâmetros →
              </button>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <p className="text-xs font-semibold text-slate-700">Regras auditadas automaticamente:</p>
                <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs text-slate-600">
                  {RA_GENERAL_ERROR_RULES.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-700">Especificações e prazos SLA:</p>
                <ul className="mt-2 space-y-1 text-[11px] text-slate-700">
                  {scripts.filter((s) => s.enabled).map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 border-b border-slate-100 py-1">
                      <span className="font-medium text-slate-900">{p.title}</span>
                      <span className="truncate font-mono text-slate-500">
                        {p.specification} · {p.deadlineDays === 0 ? 'Imediato' : `${p.deadlineDays}d`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'audit' && raWorkbook && (
        <>
          {raWorkbook.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <p className="font-semibold">Observações na leitura da planilha de R.A.:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {raWorkbook.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Filters Toolbar */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5">
            <div className="flex flex-col gap-2 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Motivos de Atendimento, Prazos SLA e Auditoria de R.A.
                  </h2>
                  {raWorkbook.isSample && (
                    <span className="text-xs font-medium text-amber-700">· Planilha de exemplo</span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  Arquivo: <strong className="font-medium text-slate-700">{raWorkbook.fileName}</strong>{' '}
                  (aba {raWorkbook.sheetName}) · {activeScriptsCount} regra(s) ativa(s)
                </p>
              </div>
              {(selectedSpec !== 'all' ||
                selectedAgent !== 'all' ||
                auditFilter !== 'all' ||
                dateStart !== '' ||
                dateEnd !== '' ||
                query !== '') && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="self-start text-xs font-semibold text-[#006875] hover:underline whitespace-nowrap cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              {/* Audit Status Switcher including Overdue & Duplicates */}
              <div className="inline-flex flex-wrap items-center rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setAuditFilter('all');
                    setPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    auditFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todos ({stats.total})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuditFilter('errors');
                    setPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    auditFilter === 'errors'
                      ? 'bg-white text-red-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Com Erro ({stats.errorCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuditFilter('overdue');
                    setPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    auditFilter === 'overdue'
                      ? 'bg-white text-amber-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Fora do Prazo SLA ({stats.overdueCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuditFilter('duplicates');
                    setPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    auditFilter === 'duplicates'
                      ? 'bg-white text-sky-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Duplicidade Matrícula ({stats.duplicateCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuditFilter('compliant');
                    setPage(1);
                  }}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    auditFilter === 'compliant'
                      ? 'bg-white text-emerald-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Conformes ({stats.compliantCount})
                </button>
              </div>

              <select
                aria-label="Filtrar por Especificação (Motivo)"
                value={selectedSpec}
                onChange={(e) => {
                  setSelectedSpec(e.target.value);
                  setPage(1);
                }}
                className="max-w-[240px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-[#006875] focus:bg-white focus:outline-none"
              >
                <option value="all">Todas as especificações ({specOptions.length})</option>
                {specOptions.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              {/* User / Operator Filter */}
              <select
                aria-label="Filtrar por Usuário (Operador)"
                value={selectedAgent}
                onChange={(e) => {
                  setSelectedAgent(e.target.value);
                  setPage(1);
                }}
                className="max-w-[230px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-[#006875] focus:bg-white focus:outline-none"
              >
                <option value="all">Todos os usuários ({agentOptions.length})</option>
                {agentOptions.map((u) => (
                  <option key={u.name} value={u.name}>
                    {u.name} ({u.count})
                  </option>
                ))}
              </select>

              <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600">
                <span className="font-medium text-slate-500 whitespace-nowrap">Período</span>
                <input
                  type="date"
                  aria-label="Data inicial R.A."
                  value={dateStart}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDateStart(val);
                    if (val && dateEnd && val > dateEnd) setDateEnd('');
                    setPage(1);
                  }}
                  className="bg-transparent font-mono text-[11px] font-medium text-slate-700 tabular-nums focus:outline-none cursor-pointer"
                />
                <span className="text-slate-400" aria-hidden="true">
                  até
                </span>
                <input
                  type="date"
                  aria-label="Data final R.A."
                  value={dateEnd}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDateEnd(val);
                    if (val && dateStart && val < dateStart) setDateStart('');
                    setPage(1);
                  }}
                  className="bg-transparent font-mono text-[11px] font-medium text-slate-700 tabular-nums focus:outline-none cursor-pointer"
                />
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="RA, usuário, matrícula ou relato..."
                  className="w-56 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#006875] focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* 4-Column KPI Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-[#006875] bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Total de R.A.s Analisadas</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {stats.total}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {motives.length} especificação(ões) distinta(s)
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-sky-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Maior Motivo de Atendimento</p>
              <p
                className="mt-1.5 truncate font-display text-base font-semibold text-slate-900"
                title={motives[0]?.specification}
              >
                {motives[0]?.specification ?? 'Sem dados'}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {motives[0]
                  ? `${motives[0].totalCount} R.A.s (${motives[0].sharePercent.toFixed(1)}% do fluxo)`
                  : '--'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-emerald-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">Conformes ao Script e SLA</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                {stats.compliancePct.toFixed(1)}%
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {stats.compliantCount} de {stats.total} sem desvios ({stats.errorPct.toFixed(1)}% c/ erro)
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/90 border-t-2 border-t-red-600 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <p className="text-xs font-medium text-slate-500">SLA Excedido e Duplicidades</p>
              <p className="mt-1.5 font-mono text-2xl font-semibold text-red-700 tabular-nums">
                {stats.overdueCount} prazo · {stats.duplicateCount} dup.
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {stats.errorCount} R.A.(s) com alerta total no recorte
              </p>
            </div>
          </div>

          {/* Motives Ranking Chart + Error Summary */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6 lg:col-span-7">
              <div className="flex items-baseline justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Maiores Motivos de Atendimento (Especificação)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Volume conforme (verde/petróleo) vs com erro/atraso/duplicidade (âmbar) · Clique para filtrar
                  </p>
                </div>
                {selectedSpec !== 'all' && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSpec('all');
                      setPage(1);
                    }}
                    className="text-xs font-semibold text-[#006875] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Mostrar todos
                  </button>
                )}
              </div>

              {motives.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  Nenhum motivo registrado no filtro atual.
                </p>
              ) : (
                <div className="mt-4 space-y-2.5">
                  {motives.map((m) => {
                    const isSelected = selectedSpec === m.specification;
                    const barW = Math.max(4, (m.totalCount / maxMotiveCount) * 100);
                    const okShare = m.totalCount > 0 ? (m.compliantCount / m.totalCount) * 100 : 100;
                    return (
                      <button
                        key={m.specification}
                        type="button"
                        onClick={() => {
                          setSelectedSpec(isSelected ? 'all' : m.specification);
                          setPage(1);
                        }}
                        className={`block w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[#006875] bg-[#eef6f7]/70'
                            : 'border-slate-100 bg-slate-50/40 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-slate-900">{m.specification}</span>
                          <span className="shrink-0 font-mono text-slate-700 tabular-nums">
                            {m.totalCount} ({m.sharePercent.toFixed(1)}%) ·{' '}
                            <span className={m.errorCount > 0 ? 'text-amber-700 font-semibold' : 'text-emerald-700'}>
                              {m.errorCount} erro(s)
                            </span>
                            {m.overdueCount > 0 && (
                              <span className="text-red-700"> · {m.overdueCount} SLA</span>
                            )}
                            {m.duplicateCount > 0 && (
                              <span className="text-sky-700"> · {m.duplicateCount} dup.</span>
                            )}
                          </span>
                        </div>
                        <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                          <div className="flex h-full overflow-hidden rounded-full" style={{width: `${barW}%`}}>
                            <div className="h-full bg-[#007b8a]" style={{width: `${okShare}%`}} />
                            <div className="h-full bg-amber-400" style={{width: `${100 - okShare}%`}} />
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-6 lg:col-span-5">
              <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Principais Alertas Detectados (PDF + SLA + Duplicidade)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Ocorrências por regra configurada
                  </p>
                </div>

                {stats.topErrorCategories.length === 0 ? (
                  <p className="py-6 text-center text-xs font-medium text-emerald-700">
                    Nenhum erro encontrado no recorte atual.
                  </p>
                ) : (
                  <div className="mt-3 divide-y divide-slate-100 text-xs tabular-nums">
                    {stats.topErrorCategories.map((err) => (
                      <div key={err.label} className="flex items-center justify-between py-2.5">
                        <span className="text-slate-700">{err.label}</span>
                        <span className="font-mono font-semibold text-amber-700">
                          {err.count} ocorrência(s)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
                <div className="flex items-baseline justify-between border-b border-slate-200 pb-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      R.A.s por Usuário / Operador
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Clique em um usuário para filtrar as R.A.s abertas por ele
                    </p>
                  </div>
                  {selectedAgent !== 'all' && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAgent('all');
                        setPage(1);
                      }}
                      className="text-xs font-semibold text-[#006875] hover:underline whitespace-nowrap cursor-pointer"
                    >
                      Mostrar todos
                    </button>
                  )}
                </div>

                <div className="mt-3 max-h-56 divide-y divide-slate-100 overflow-y-auto text-xs tabular-nums">
                  {agentOptions.map((u) => {
                    const isSelected = selectedAgent === u.name;
                    return (
                      <button
                        key={u.name}
                        type="button"
                        onClick={() => {
                          setSelectedAgent(isSelected ? 'all' : u.name);
                          setPage(1);
                        }}
                        className={`flex w-full items-center justify-between px-2 py-2 text-left transition-colors cursor-pointer ${
                          isSelected ? 'bg-[#eef6f7] text-[#006875]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <span className="truncate font-medium text-slate-800">{u.name}</span>
                        <span className="shrink-0 font-mono text-slate-700">
                          {u.count} R.A.(s) ·{' '}
                          <span className={u.errorCount > 0 ? 'font-semibold text-amber-700' : 'text-emerald-700'}>
                            {u.errorCount} erro(s)
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 bg-white/95 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-6">
                <div className="border-b border-slate-200 pb-3">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Perfil do Imóvel
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Distribuição dos atendimentos por perfil
                  </p>
                </div>

                <div className="mt-3 divide-y divide-slate-100 text-xs tabular-nums">
                  {stats.profiles.map((p) => (
                    <div key={p.name} className="flex items-center justify-between py-2">
                      <span className="text-slate-700">{p.name}</span>
                      <span className="font-mono font-medium text-slate-900">
                        {p.count} ({p.pct.toFixed(1)}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Detailed R.A. Audit Table */}
          <div className="rounded-xl border border-slate-200/90 bg-white/95 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex flex-col gap-2 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Detalhamento, Prazos e Duplicidades por R.A.
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  {filteredRecords.length} registro(s) exibido(s) · Auditoria completa (Script PDF, SLA de Atendimento × Encerramento e Matrícula em sequência)
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="px-4 py-3 whitespace-nowrap">Status</th>
                    <th className="px-4 py-3 whitespace-nowrap">RA / Matrícula / Usuário</th>
                    <th className="px-4 py-3 whitespace-nowrap">Atend. · Encerr. / Prazo</th>
                    <th className="px-4 py-3 whitespace-nowrap">Especificação Aberta</th>
                    <th className="px-4 py-3">Observação (Descrição do Contato)</th>
                    <th className="px-4 py-3">Diagnóstico / Erros Apontados</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 align-top">
                  {pageRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                        Nenhum registro encontrado com os filtros atuais.
                      </td>
                    </tr>
                  ) : (
                    pageRows.map((row) => (
                      <tr
                        key={row.id}
                        className={row.isCompliant ? 'hover:bg-slate-50/70' : 'bg-amber-50/35 hover:bg-amber-50/60'}
                      >
                        <td className="px-4 py-3 whitespace-nowrap">
                          {row.isCompliant ? (
                            <span className="inline-flex items-center gap-1 font-medium text-teal-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Conforme</span>
                            </span>
                          ) : (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                <span>Com Alerta</span>
                              </span>
                              {row.isOverdue && (
                                <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-800">
                                  <Clock className="h-3 w-3" />
                                  <span>SLA Excedido</span>
                                </div>
                              )}
                              {row.isDuplicateRegistration && (
                                <div className="flex items-center gap-1 text-[11px] font-semibold text-sky-700">
                                  <Copy className="h-3 w-3" />
                                  <span>Duplicidade ({row.duplicateGroupSize}×)</span>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-800 whitespace-nowrap tabular-nums">
                          <div className="font-semibold text-slate-900">{row.raNumber}</div>
                          <div className={row.isDuplicateRegistration ? 'font-semibold text-sky-700' : 'text-slate-500'}>
                            Mat: {row.registration}
                          </div>
                          <div className="max-w-[155px] truncate font-sans text-slate-700" title={row.agent}>
                            Op: {row.agent}
                          </div>
                          <div className="max-w-[155px] truncate font-sans text-slate-500">{row.clientName}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-700 whitespace-nowrap tabular-nums">
                          <div>{row.attendanceDateDisplay}</div>
                          <div className="text-slate-500">Fim: {row.closingDateDisplay}</div>
                          <div className="font-sans text-slate-500">
                            {row.status} · {row.propertyProfile}
                            {row.elapsedDays !== null && (
                              <span className={row.isOverdue ? ' font-semibold text-red-700' : ' text-slate-600'}>
                                {' '}· {row.elapsedDays.toFixed(1).replace('.', ',')}d
                                {row.slaLimitDays !== null && row.slaLimitDays > 0
                                  ? ` / ${row.slaLimitDays}d`
                                  : ''}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="max-w-[210px] px-4 py-3 font-medium text-slate-900">
                          {row.specification}
                          {row.suggestedSpecification && (
                            <div className="mt-1 text-[11px] font-normal text-[#006875]">
                              Sugerida: {row.suggestedSpecification}
                            </div>
                          )}
                        </td>
                        <td className="max-w-[300px] px-4 py-3 leading-relaxed text-slate-700">
                          {row.observation || <span className="italic text-slate-400">Observação vazia</span>}
                        </td>
                        <td className="max-w-[290px] px-4 py-3">
                          {row.isCompliant ? (
                            <span className="text-slate-500">
                              Atende ao script e SLA: {row.matchedScriptTitle ?? 'Padrão PDF'}
                            </span>
                          ) : (
                            <ul className="space-y-1 text-red-800">
                              {row.issues.map((issue, idx) => (
                                <li key={idx} className="leading-snug">
                                  <strong className="font-semibold">{issue.categoryLabel}:</strong>{' '}
                                  {issue.message}
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {filteredRecords.length > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600 tabular-nums">
                <span>
                  Página {safePage} de {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Anterior</span>
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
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
    </div>
  );
};
