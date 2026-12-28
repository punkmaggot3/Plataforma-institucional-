import { useEffect, useState } from 'react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { AppUser, AuditLogRow } from '../types.ts';

export function AuditLogView({ user }: { user: AppUser }) {
  const role = normalizeRole(user.role);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    authFetch('/api/audit-logs?limit=150')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => setLogs(Array.isArray(rows) ? rows : []))
      .finally(() => setLoading(false));
  }, [user.id]);

  const filtered = logs.filter((l) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      l.action.toLowerCase().includes(q) ||
      l.entityType.toLowerCase().includes(q) ||
      l.reason.toLowerCase().includes(q) ||
      l.performedByEmail.toLowerCase().includes(q) ||
      l.newValue.toLowerCase().includes(q)
    );
  });

  const subtitle =
    role === 'ESTUDIANTE'
      ? 'Solo eventos y cambios académicos asociados directamente a tu cuenta estudiantil'
      : role === 'DOCENTE'
        ? 'Registro de tus acciones y novedades de los cursos donde dictas clase o ejerces dirección'
        : role === 'COORDINADOR'
          ? 'Eventos de las sedes y jornadas que tienes asignadas'
          : 'Registro inmutable de notas, ajustes, causales, traslados, importaciones y cambios de configuración';

  const heading =
    role === 'ESTUDIANTE'
      ? 'Mi historial y trazabilidad'
      : 'Historial y bitácora institucional';

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs text-slate-500">{subtitle}</p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">{heading}</h1>
        </div>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filtrar por acción, usuario o motivo..."
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm sm:w-72"
        />
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Cargando bitácora...</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            {role === 'ESTUDIANTE'
              ? 'Aún no hay movimientos o cambios registrados para tu cuenta.'
              : 'No se encontraron eventos en la bitácora para tu alcance o filtro actual.'}
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
              <tr>
                <th className="px-5 py-3">Fecha y hora</th>
                <th className="px-4 py-3">Acción / Entidad</th>
                <th className="px-4 py-3">Anterior</th>
                <th className="px-4 py-3">Nuevo</th>
                <th className="px-4 py-3">Motivo</th>
                <th className="px-5 py-3">Usuario</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-5 py-3 font-mono text-xs tabular-nums text-slate-600">
                    {new Date(l.createdAt).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{l.action.replaceAll('_', ' ')}</div>
                    <div className="font-mono text-[11px] text-slate-500">{l.entityType} #{l.entityId}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500">{l.previousValue || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-800">{l.newValue || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{l.reason || '—'}</td>
                  <td className="px-5 py-3 text-xs text-slate-600">{l.performedByEmail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
