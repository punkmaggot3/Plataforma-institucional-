import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';

interface TableStatus {
  key: string;
  label: string;
  group: string;
  description: string;
  dependents: string[];
  protectedOnFullReset: boolean;
  rowCount: number;
}

interface IntegrityCheck {
  key: string;
  label: string;
  issues: number;
}

interface DbStatusPayload {
  connected: boolean;
  checkedAt: string;
  institutionsCount: number;
  tablesCount: number;
  totalRows: number;
  totalIssues: number;
  checks: IntegrityCheck[];
  tables: TableStatus[];
}

export function DatabaseMaintenancePanel({
  onRefreshBootstrap,
}: {
  onRefreshBootstrap: () => Promise<void>;
}) {
  const [status, setStatus] = useState<DbStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [exporting, setExporting] = useState(false);
  const [hasExported, setHasExported] = useState(false);

  // Reset modal wizard
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetMode, setResetMode] = useState<'ALL' | 'CUSTOM'>('CUSTOM');
  const [confirmWord, setConfirmWord] = useState('');
  const [rectorPassword, setRectorPassword] = useState('');
  const [resetting, setResetting] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await authFetch('/api/admin/database/status');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo consultar el estado de la base de datos.');
      setStatus(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error consultando base de datos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const groupedTables = useMemo(() => {
    if (!status) return [];
    const map = new Map<string, TableStatus[]>();
    for (const t of status.tables) {
      const list = map.get(t.group) ?? [];
      list.push(t);
      map.set(t.group, list);
    }
    return Array.from(map.entries());
  }, [status]);

  // Compute effective affected tables including FK dependents when in CUSTOM mode
  const effectiveResetTables = useMemo(() => {
    if (!status) return [];
    if (resetMode === 'ALL') return status.tables;
    const byKey = new Map(status.tables.map((t) => [t.key, t]));
    const expanded = new Set<string>();
    const queue = [...selectedTables];
    while (queue.length > 0) {
      const k = queue.shift()!;
      const meta = byKey.get(k);
      if (!meta || expanded.has(k)) continue;
      expanded.add(k);
      for (const dep of meta.dependents) {
        if (!expanded.has(dep)) queue.push(dep);
      }
    }
    return status.tables.filter((t) => expanded.has(t.key));
  }, [status, resetMode, selectedTables]);

  const effectiveRowCount = useMemo(
    () => effectiveResetTables.reduce((s, t) => s + t.rowCount, 0),
    [effectiveResetTables]
  );

  const toggleTable = (key: string) => {
    setSelectedTables((prev) =>
      prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]
    );
  };

  const toggleGroup = (items: TableStatus[]) => {
    const keys = items.map((t) => t.key);
    const allSelected = keys.every((k) => selectedTables.includes(k));
    if (allSelected) {
      setSelectedTables((prev) => prev.filter((k) => !keys.includes(k)));
    } else {
      setSelectedTables((prev) => Array.from(new Set([...prev, ...keys])));
    }
  };

  const handleExport = async (format: 'json' | 'csv', onlySelected: boolean) => {
    setError('');
    setMsg('');
    if (onlySelected && selectedTables.length === 0) {
      setError('Selecciona al menos una tabla para exportar.');
      return;
    }
    setExporting(true);
    try {
      const res = await authFetch('/api/admin/database/export', {
        method: 'POST',
        body: JSON.stringify({
          format,
          tables: onlySelected ? selectedTables : undefined,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || 'No se pudo generar el respaldo.');
      }
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `respaldo-ietgm.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setHasExported(true);
      setMsg(`Respaldo descargado correctamente (${filename}). Las claves de usuario fueron excluidas por seguridad.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error descargando respaldo.');
    } finally {
      setExporting(false);
    }
  };

  const openResetModal = (mode: 'ALL' | 'CUSTOM') => {
    setError('');
    setMsg('');
    setResetMode(mode);
    setConfirmWord('');
    setRectorPassword('');
    setResetModalOpen(true);
  };

  const handleExecuteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    if (resetMode === 'CUSTOM' && selectedTables.length === 0) {
      setError('Selecciona al menos una tabla para reiniciar.');
      return;
    }
    if (confirmWord.trim() !== 'REINICIAR') {
      setError('Escribe exactamente REINICIAR para confirmar la operación.');
      return;
    }
    setResetting(true);
    try {
      const res = await authFetch('/api/admin/database/reset', {
        method: 'POST',
        body: JSON.stringify({
          mode: resetMode,
          selectedTables: resetMode === 'CUSTOM' ? selectedTables : [],
          confirmationText: confirmWord.trim(),
          rectorPassword,
          preserveCurrentRector: true,
          exportedFirst: hasExported,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo reiniciar la información.');
      setResetModalOpen(false);
      setSelectedTables([]);
      setRectorPassword('');
      setConfirmWord('');
      setMsg(
        `Reinicio completado: ${json.totalDeleted} registros eliminados en ${json.tablesCleared.length} tablas. Tu cuenta de Rector se conservó activa.`
      );
      await loadStatus();
      await onRefreshBootstrap();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error ejecutando el reinicio.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          <span>{error}</span>
          <button onClick={() => setError('')}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {msg && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <span>{msg}</span>
          <button onClick={() => setMsg('')}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* Health Summary */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-[#EDF5FC] text-[#0A5EB0]">
              <Database className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Estado de la base de datos e integridad
              </h2>
              <p className="text-xs text-slate-500">
                Solo disponible para Rectoría · Respaldo previo y reinicio total o personalizado por tabla
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Validar tablas
          </button>
        </div>

        {status && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5">
                <div className="text-[11px] font-medium text-emerald-800">Conexión</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Activa
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-600">Tablas validadas</div>
                <div className="mt-1 font-mono text-2xl font-bold text-slate-900">{status.tablesCount}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-600">Total de registros</div>
                <div className="mt-1 font-mono text-2xl font-bold text-[#0A5EB0]">{status.totalRows}</div>
              </div>
              <div className={`rounded-lg border p-3.5 ${status.totalIssues === 0 ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
                <div className="text-[11px] font-medium text-slate-700">Inconsistencias</div>
                <div className={`mt-1 font-mono text-2xl font-bold ${status.totalIssues === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {status.totalIssues}
                </div>
              </div>
            </div>

            {status.totalIssues > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4" /> Se detectaron registros inconsistentes:
                </div>
                <ul className="list-disc pl-5">
                  {status.checks.filter((c) => c.issues > 0).map((c) => (
                    <li key={c.key}>{c.label}: {c.issues}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      {/* Backup & Reset Actions Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              1. Exportar respaldo antes de reiniciar
            </h3>
            <p className="text-xs text-slate-500">
              Descarga una copia de seguridad completa o solo de las tablas que marcaste (las claves y tokens nunca se incluyen en el archivo).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport('json', false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" /> Respaldo completo (JSON)
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport('csv', false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#0A5EB0] bg-[#EDF5FC] px-3.5 py-2 text-xs font-medium text-[#0A5EB0] hover:bg-[#dbeaf9] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" /> Respaldo completo (CSV)
            </button>
            {selectedTables.length > 0 && (
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExport('json', true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" /> Exportar selección ({selectedTables.length})
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-red-800">
              2. Reiniciar información de la base de datos
            </h3>
            <p className="text-xs text-slate-500">
              Elige entre eliminar todos los registros institucionales o reiniciar únicamente las tablas seleccionadas abajo. Tu cuenta de Rector siempre se conserva.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => openResetModal('CUSTOM')}
              disabled={selectedTables.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Reiniciar seleccionadas ({selectedTables.length})
            </button>
            <button
              type="button"
              onClick={() => openResetModal('ALL')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-800"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> Reiniciar toda la base de datos
            </button>
          </div>
        </div>
      </div>

      {/* Grouped Table Picker */}
      {status && (
        <div className="space-y-4">
          {groupedTables.map(([group, items]) => {
            const allSelected = items.every((t) => selectedTables.includes(t.key));
            const groupTotal = items.reduce((s, t) => s + t.rowCount, 0);
            return (
              <div key={group} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
                  <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs font-semibold text-slate-900">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={() => toggleGroup(items)}
                      className="accent-[#0A5EB0]"
                    />
                    {group}
                  </label>
                  <span className="font-mono text-[11px] text-slate-500">
                    {items.length} tablas · {groupTotal} registros
                  </span>
                </div>
                <div className="divide-y divide-slate-100">
                  {items.map((t) => (
                    <label
                      key={t.key}
                      className="flex cursor-pointer items-center justify-between gap-4 px-5 py-2.5 text-xs hover:bg-slate-50"
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={selectedTables.includes(t.key)}
                          onChange={() => toggleTable(t.key)}
                          className="mt-0.5 accent-[#0A5EB0]"
                        />
                        <div>
                          <div className="font-medium text-slate-900">
                            {t.label}{' '}
                            <span className="font-mono text-[10px] font-normal text-slate-400">({t.key})</span>
                          </div>
                          <div className="text-[11px] text-slate-500">{t.description}</div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-semibold text-slate-700">
                        {t.rowCount}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Confirmation Modal Wizard */}
      {resetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleExecuteReset}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl my-8"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-red-700">
                <ShieldAlert className="h-5 w-5 shrink-0" />
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Confirmar reinicio de información
                </h3>
              </div>
              <button type="button" onClick={() => setResetModalOpen(false)}>
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>

            {/* Mode selector inside modal */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setResetMode('ALL')}
                className={`rounded-lg border p-3 text-left text-xs ${
                  resetMode === 'ALL'
                    ? 'border-red-500 bg-red-50 text-red-900'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                <div className="font-semibold">Eliminar todos los registros</div>
                <div className="mt-0.5 text-[11px] opacity-80">Reinicio total (conserva tu cuenta Rector)</div>
              </button>
              <button
                type="button"
                onClick={() => setResetMode('CUSTOM')}
                className={`rounded-lg border p-3 text-left text-xs ${
                  resetMode === 'CUSTOM'
                    ? 'border-amber-500 bg-amber-50 text-amber-900'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                <div className="font-semibold">Personalizado por tabla</div>
                <div className="mt-0.5 text-[11px] opacity-80">{selectedTables.length} tabla(s) marcada(s)</div>
              </button>
            </div>

            {/* Summary of affected tables including dependents */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
              <div className="font-semibold text-slate-800">
                Se eliminarán aproximadamente <span className="font-mono text-red-700">{effectiveRowCount}</span> registros en{' '}
                <span className="font-mono">{effectiveResetTables.length}</span> tablas:
              </div>
              <div className="max-h-28 overflow-y-auto text-[11px] text-slate-600">
                {effectiveResetTables.length === 0
                  ? 'Marca al menos una tabla en la lista principal antes de continuar.'
                  : effectiveResetTables.map((t) => `${t.label} (${t.rowCount})`).join(' · ')}
              </div>
              {resetMode === 'CUSTOM' && effectiveResetTables.length > selectedTables.length && (
                <div className="text-[11px] text-amber-800">
                  * Se incluyen automáticamente tablas dependientes para mantener la integridad de la base de datos.
                </div>
              )}
            </div>

            {/* Backup prompt right before wiping */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-3 py-2.5 text-xs">
              <span className="text-[#1A2B6D]">
                {hasExported ? 'Respaldo descargado en esta sesión.' : 'Recomendado: descarga un respaldo antes de continuar.'}
              </span>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExport('json', resetMode === 'CUSTOM')}
                className="inline-flex items-center gap-1 rounded bg-[#0A5EB0] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#084C8F]"
              >
                <Download className="h-3 w-3" /> Exportar JSON
              </button>
            </div>

            <div className="space-y-2.5">
              <label className="block text-xs space-y-1">
                <span className="font-medium text-slate-700">
                  Escribe <strong className="font-mono text-red-700">REINICIAR</strong> para confirmar
                </span>
                <input
                  required
                  value={confirmWord}
                  onChange={(e) => setConfirmWord(e.target.value)}
                  placeholder="REINICIAR"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </label>
              <label className="block text-xs space-y-1">
                <span className="font-medium text-slate-700">Contraseña actual del Rector</span>
                <input
                  required
                  type="password"
                  value={rectorPassword}
                  onChange={(e) => setRectorPassword(e.target.value)}
                  placeholder="Ingresa tu clave para autorizar"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setResetModalOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={resetting || effectiveResetTables.length === 0 || confirmWord.trim() !== 'REINICIAR' || !rectorPassword}
                className="rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
              >
                {resetting ? 'Reiniciando...' : 'Ejecutar reinicio'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
