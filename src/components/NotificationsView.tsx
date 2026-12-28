import { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck, ClipboardList, Eye, MailCheck, Search, Send, Trash2 } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { AppUser, NotificationRow } from '../types.ts';

export function NotificationsView({
  user,
  onUnreadCountChange,
  onOpenGradebook,
}: {
  user: AppUser;
  onUnreadCountChange: (count: number) => void;
  onOpenGradebook?: (assignmentId: number, periodId: number) => void;
}) {
  const role = normalizeRole(user.role);
  const isRector = role === 'RECTOR';

  const [tab, setTab] = useState<'received' | 'sent'>(isRector ? 'sent' : 'received');
  const [received, setReceived] = useState<NotificationRow[]>([]);
  const [sent, setSent] = useState<NotificationRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await authFetch('/api/notifications');
      if (!res.ok) throw new Error((await res.json()).error || 'No se pudieron cargar las notificaciones.');
      const data: { received: NotificationRow[]; sent: NotificationRow[]; unreadCount: number } = await res.json();
      setReceived(data.received ?? []);
      setSent(data.sent ?? []);
      const count = data.unreadCount ?? 0;
      setUnreadCount(count);
      onUnreadCountChange(count);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando notificaciones.');
    } finally {
      setLoading(false);
    }
  }, [onUnreadCountChange]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleMarkRead = async (id: number) => {
    setError('');
    const res = await authFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    if (!res.ok) {
      setError('No se pudo marcar la notificación como leída.');
      return;
    }
    setReceived((prev) =>
      prev.map((n) => (n.id === id ? { ...n, isRead: true, readAt: new Date().toISOString() } : n))
    );
    setUnreadCount((prev) => {
      const next = Math.max(0, prev - 1);
      onUnreadCountChange(next);
      return next;
    });
  };

  const handleMarkAllRead = async () => {
    setError('');
    setFeedback('');
    const res = await authFetch('/api/notifications/read-all', { method: 'POST' });
    if (!res.ok) {
      setError('No se pudieron marcar todas como leídas.');
      return;
    }
    const now = new Date().toISOString();
    setReceived((prev) => prev.map((n) => ({ ...n, isRead: true, readAt: n.readAt ?? now })));
    setUnreadCount(0);
    onUnreadCountChange(0);
    setFeedback('Todas tus notificaciones fueron marcadas como leídas.');
  };

  const q = search.trim().toLowerCase();
  const matchesSearch = (n: NotificationRow) => {
    if (!q) return true;
    const hay = `${n.title} ${n.message} ${n.justification} ${n.studentName} ${n.courseCode} ${n.subjectName} ${n.activityName} ${n.recipientName ?? ''} ${n.performedByName}`.toLowerCase();
    return hay.includes(q);
  };

  const visibleReceived = received.filter((n) => (!onlyUnread || !n.isRead) && matchesSearch(n));
  const visibleSent = sent.filter(matchesSearch);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs text-slate-500">
            {isRector
              ? 'Seguimiento oficial de justificaciones enviadas a docentes y coordinadores por cambios de nota'
              : role === 'COORDINADOR'
                ? 'Alertas sobre modificaciones de notas realizadas por Rectoría en tus sedes y jornadas asignadas'
                : 'Alertas sobre modificaciones de notas realizadas por Rectoría en tus áreas asignadas'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">
            Notificaciones y justificaciones de notas
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tab === 'received' && unreadCount > 0 && (
            <button
              onClick={handleMarkAllRead}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-3 py-2 text-xs font-medium text-[#0A5EB0] hover:bg-[#DDECF9]"
            >
              <CheckCheck className="h-3.5 w-3.5" /> Marcar todas como leídas ({unreadCount})
            </button>
          )}
        </div>
      </div>

      {/* Tabs & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {isRector && (
            <button
              onClick={() => setTab('sent')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium ${
                tab === 'sent'
                  ? 'bg-[#0A5EB0] text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Send className="h-3.5 w-3.5" /> Cambios justificados enviados ({sent.length})
            </button>
          )}
          <button
            onClick={() => setTab('received')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium ${
              tab === 'received'
                ? 'bg-[#0A5EB0] text-white'
                : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Bell className="h-3.5 w-3.5" /> Recibidas ({received.length})
            {unreadCount > 0 && (
              <span className="ml-1 rounded-full bg-[#F5C400] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#1A2B6D]">
                {unreadCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {tab === 'received' && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={onlyUnread}
                onChange={(e) => setOnlyUnread(e.target.checked)}
                className="rounded border-slate-300 text-[#0A5EB0]"
              />
              Solo no leídas
            </label>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar estudiante, curso, motivo..."
              className="w-64 rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 text-xs focus:border-[#0A5EB0] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">{error}</div>}
      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">{feedback}</div>}

      {loading ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Cargando notificaciones...
        </div>
      ) : tab === 'received' ? (
        visibleReceived.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white p-10 text-center">
            <Bell className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-medium text-slate-700">No tienes notificaciones por mostrar</p>
            <p className="mt-1 text-xs text-slate-500">
              Cuando Rectoría modifique una nota o se registre/confirme una recuperación en tus áreas o sedes asignadas, aparecerá aquí inmediatamente.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {visibleReceived.map((n) => {
              const isDelete = n.type === 'RECTOR_ACTIVITY_DELETE';
              const isRecovery = n.type.startsWith('RECOVERY_');
              const isObjected = n.type === 'RECOVERY_GRADE_OBJECTED';
              return (
                <article
                  key={n.id}
                  className={`rounded-xl border bg-white p-5 transition-colors ${
                    !n.isRead ? 'border-l-4 border-[#0A5EB0] border-l-[#F5C400] bg-[#EDF5FC]/25' : 'border-slate-200'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div
                        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                          isDelete || isObjected ? 'bg-red-50 text-red-700' : isRecovery ? 'bg-emerald-50 text-emerald-700' : 'bg-[#EDF5FC] text-[#0A5EB0]'
                        }`}
                      >
                        {isDelete ? <Trash2 className="h-4 w-4" /> : <ClipboardList className="h-4 w-4" />}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900">{n.title}</h3>
                          {!n.isRead && (
                            <span className="rounded bg-[#F5C400] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#1A2B6D]">
                              Nueva
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-600">{n.message}</p>
                      </div>
                    </div>
                    <span className="whitespace-nowrap font-mono text-[11px] text-slate-500">
                      {new Date(n.createdAt).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}
                    </span>
                  </div>

                  {/* Change summary strip */}
                  <div className="mt-4 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs sm:grid-cols-4">
                    <div>
                      <span className="block text-[10px] font-semibold uppercase text-slate-400">Curso / Materia</span>
                      <span className="font-medium text-slate-800">
                        {n.courseCode ? `Curso ${n.courseCode}` : '—'} · {n.subjectName || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] font-semibold uppercase text-slate-400">
                        {isDelete ? 'Actividad eliminada' : isRecovery ? 'Estudiante / Plan' : 'Estudiante / Actividad'}
                      </span>
                      <span className="font-medium text-slate-800">
                        {isDelete ? n.activityName : `${n.studentName || '—'} · ${n.activityName}`}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] font-semibold uppercase text-slate-400">
                        {isRecovery ? 'Nota' : 'Modificación'}
                      </span>
                      <span className="font-mono font-semibold text-[#1A2B6D]">
                        {n.previousScore || '—'} → {n.newScore || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] font-semibold uppercase text-slate-400">Realizado por</span>
                      <span className="text-slate-700">{n.performedByName || n.performedByEmail}</span>
                    </div>
                  </div>

                  {/* Mandatory justification / detail block */}
                  <div
                    className={`mt-3 rounded-lg border px-4 py-3 text-xs ${
                      isObjected
                        ? 'border-red-200 bg-red-50 text-red-950'
                        : isRecovery
                          ? 'border-[#C6DCF2] bg-[#EDF5FC] text-[#1A2B6D]'
                          : 'border-amber-200 bg-amber-50 text-amber-950'
                    }`}
                  >
                    <div
                      className={`font-semibold uppercase tracking-wide text-[10px] ${
                        isObjected ? 'text-red-800' : isRecovery ? 'text-[#0A5EB0]' : 'text-amber-800'
                      }`}
                    >
                      {isRecovery ? 'Detalle / Observación de recuperación' : 'Justificación registrada por Rectoría'}
                    </div>
                    <p className="mt-1 leading-relaxed">{n.justification || 'Sin observaciones adicionales.'}</p>
                  </div>

                  {/* Actions */}
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
                    {role === 'DOCENTE' && n.assignmentId && n.periodId && onOpenGradebook && (
                      <button
                        onClick={() => onOpenGradebook(n.assignmentId!, n.periodId!)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6DCF2] bg-white px-3 py-1.5 text-xs font-medium text-[#0A5EB0] hover:bg-[#EDF5FC]"
                      >
                        <Eye className="h-3.5 w-3.5" /> Abrir planilla SIEE
                      </button>
                    )}
                    {!n.isRead ? (
                      <button
                        onClick={() => handleMarkRead(n.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#084C8F]"
                      >
                        <MailCheck className="h-3.5 w-3.5" /> Marcar como leída
                      </button>
                    ) : (
                      <span className="text-[11px] font-medium text-emerald-700">
                        Leída {n.readAt ? `el ${new Date(n.readAt).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}` : ''}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : (
        /* RECTOR SENT HISTORY WITH READ RECEIPTS */
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          {visibleSent.length === 0 ? (
            <div className="p-10 text-center">
              <Send className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">
                Aún no has enviado notificaciones por cambios de nota
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Cada vez que cambies una nota desde la Planilla SIEE, la plataforma exigirá una justificación y notificará automáticamente al docente asignado y al coordinador encargado.
              </p>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3">Fecha</th>
                  <th className="px-3 py-3">Destinatario</th>
                  <th className="px-3 py-3">Curso / Materia</th>
                  <th className="px-3 py-3">Detalle / Cambio</th>
                  <th className="px-3 py-3">Justificación</th>
                  <th className="px-4 py-3 text-right">Lectura</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleSent.map((n) => (
                  <tr key={n.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-500">
                      {new Date(n.createdAt).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-medium text-slate-900">{n.recipientName || `Usuario #${n.recipientUserId}`}</div>
                      <div className="text-[11px] font-medium text-[#1A2B6D]">{n.recipientRole}</div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-mono font-semibold text-slate-800">Curso {n.courseCode || '—'}</div>
                      <div className="text-[11px] text-slate-500">{n.subjectName || '—'}</div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-medium text-slate-800">
                        {n.type === 'RECTOR_ACTIVITY_DELETE' ? `Actividad: ${n.activityName}` : `${n.studentName || '—'} (${n.activityName})`}
                      </div>
                      <div className="font-mono text-[11px] text-[#0A5EB0]">
                        {n.previousScore || '—'} → {n.newScore || '—'}
                      </div>
                    </td>
                    <td className="max-w-xs px-3 py-3 text-slate-700">{n.justification}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {n.isRead ? (
                        <span className="font-semibold text-emerald-700">
                          Leída {n.readAt ? `(${new Date(n.readAt).toLocaleDateString('es-CO')})` : ''}
                        </span>
                      ) : (
                        <span className="font-semibold text-amber-700">Pendiente</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
