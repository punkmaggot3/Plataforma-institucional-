import { useCallback, useEffect, useState } from 'react';
import { Bell, Download, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { computeEqualWeights, normalizeRole } from '../shared/grading.ts';
import type { AcademicBootstrap, AppUser } from '../types.ts';
import type { GradingModelConfig } from '../shared/grading.ts';

interface GradebookPayload {
  assignment: {
    id: number;
    courseCode: string;
    courseName: string;
    subjectName: string;
    subjectCode: string;
    teacherName: string;
    autoEvalEnabled: boolean;
  };
  period: { id: number; name: string; periodNumber: number };
  model: GradingModelConfig;
  activities: Array<{
    id: number;
    name: string;
    activityType: string;
    dueDate: string;
    weightPercent: number;
    observations: string;
    scoresCount?: number;
  }>;
  notificationRecipients?: Array<{
    userId: number;
    fullName: string;
    email: string;
    role: 'DOCENTE' | 'COORDINADOR';
  }>;
  rows: Array<{
    studentId: number;
    fullName: string;
    documentNumber: string;
    procedural: number | null;
    hetero: number;
    coeval: number | null;
    autoRaw: number | null;
    autoAdjusted: number | null;
    autoSubmitted: boolean;
    attitudinal: number | null;
    finalGrade: number | null;
    performanceLevel: string;
    activityScores: Record<number, { score: number; observations: string }>;
  }>;
  summary: {
    studentCount: number;
    courseAverage: number | null;
    passingCount: number;
    atRiskCount: number;
  };
}

export function GradebookView({
  bootstrap,
  user,
  selectedAssignmentId,
  selectedPeriodId,
  onSelectAssignment,
  onRefreshBootstrap,
  onNotificationsChanged,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  selectedAssignmentId: number;
  selectedPeriodId: number;
  onSelectAssignment: (id: number) => void;
  onRefreshBootstrap: () => void;
  onNotificationsChanged?: () => void;
}) {
  const role = normalizeRole(user.role);
  const isRector = role === 'RECTOR';
  const activeAssignments = bootstrap.teacherAssignments.filter((a) => {
    if (!a.active) return false;
    if (role === 'DOCENTE') return a.teacherUserId === user.id;
    return true;
  });

  const assignedCourseIds = Array.from(new Set(activeAssignments.map((a) => a.courseId)));
  const assignedCourses = assignedCourseIds
    .map((id) => bootstrap.courses.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const currentAsg = activeAssignments.find((a) => a.id === selectedAssignmentId) ?? activeAssignments[0] ?? null;
  const activeCourseId = currentAsg?.courseId ?? assignedCourses[0]?.id ?? 0;
  const subjectsForCourse = activeAssignments.filter((a) => a.courseId === activeCourseId);

  const [gb, setGb] = useState<GradebookPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // Modal: new activity
  const [showNewAct, setShowNewAct] = useState(false);
  const [actName, setActName] = useState('');
  const [actType, setActType] = useState<'ACTIVIDAD' | 'EVALUACION' | 'TAREA' | 'QUIZ' | 'TALLER'>('TALLER');
  const [actDate, setActDate] = useState(new Date().toISOString().slice(0, 10));
  const [actObs, setActObs] = useState('');

  // Modal: delete activity confirmation (no window.confirm)
  const [deleteActTarget, setDeleteActTarget] = useState<{
    id: number;
    name: string;
    scoresCount: number;
  } | null>(null);
  const [deleteActReason, setDeleteActReason] = useState('');
  const [deletingAct, setDeletingAct] = useState(false);

  // Modal: edit single cell score with audit reason
  const [editCell, setEditCell] = useState<{
    activityId: number;
    activityName: string;
    studentId: number;
    studentName: string;
    currentScore: string;
    score: string;
    reason: string;
    observations: string;
  } | null>(null);

  useEffect(() => {
    if (activeAssignments.length === 0) {
      setGb(null);
      setLoading(false);
      if (selectedAssignmentId !== 0) onSelectAssignment(0);
      return;
    }
    if (!activeAssignments.some((a) => a.id === selectedAssignmentId)) {
      onSelectAssignment(activeAssignments[0].id);
    }
  }, [activeAssignments, selectedAssignmentId, onSelectAssignment]);

  const effectiveAssignmentId = currentAsg?.id ?? 0;

  const loadGradebook = useCallback(async () => {
    if (!effectiveAssignmentId || !selectedPeriodId) {
      setGb(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(
        `/api/gradebook?assignmentId=${effectiveAssignmentId}&periodId=${selectedPeriodId}`
      );
      if (!res.ok) throw new Error((await res.json()).error || 'Error cargando planilla');
      setGb(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando planilla');
    } finally {
      setLoading(false);
    }
  }, [effectiveAssignmentId, selectedPeriodId]);

  useEffect(() => {
    void loadGradebook();
  }, [loadGradebook]);

  const handleCreateActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveAssignmentId) return;
    setError('');
    setFeedback('');
    const res = await authFetch('/api/procedural/activities', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: effectiveAssignmentId,
        periodId: selectedPeriodId,
        name: actName.trim(),
        activityType: actType,
        dueDate: actDate,
        observations: actObs.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo crear la actividad.');
      return;
    }
    setShowNewAct(false);
    setActName('');
    setActObs('');
    setFeedback('Actividad creada y porcentajes recalculados equitativamente según el número total de notas.');
    await loadGradebook();
  };

  const handleConfirmDeleteActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteActTarget) return;
    if (isRector && deleteActReason.trim().length < 10) {
      setError('Como Rector, debes escribir una justificación de al menos 10 caracteres.');
      return;
    }
    setDeletingAct(true);
    setError('');
    setFeedback('');
    try {
      const res = await authFetch(`/api/procedural/activities/${deleteActTarget.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: deleteActReason.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'No se pudo eliminar la actividad.');
        return;
      }
      setDeleteActTarget(null);
      setDeleteActReason('');
      setFeedback(
        isRector && json.notifiedCount > 0
          ? `Actividad eliminada, porcentajes recalculados y ${json.notifiedCount} notificación(es) enviada(s) a docente y coordinación.`
          : 'Actividad eliminada y porcentajes recalculados equitativamente entre las notas restantes.'
      );
      if (isRector && onNotificationsChanged) onNotificationsChanged();
      await loadGradebook();
    } finally {
      setDeletingAct(false);
    }
  };

  const handleRebalanceWeights = async () => {
    if (!effectiveAssignmentId || !selectedPeriodId) return;
    setError('');
    setFeedback('');
    const res = await authFetch('/api/procedural/activities/rebalance', {
      method: 'POST',
      body: JSON.stringify({ assignmentId: effectiveAssignmentId, periodId: selectedPeriodId }),
    });
    if (!res.ok) {
      setError('No se pudieron recalcular los porcentajes.');
      return;
    }
    setFeedback('Porcentajes ajustados equitativamente (100% dividido entre el número de notas).');
    await loadGradebook();
  };

  const handleSaveScore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCell) return;
    if (isRector && editCell.reason.trim().length < 10) {
      setError('Como Rector, debes escribir una justificación detallada (mínimo 10 caracteres) para cambiar la nota.');
      return;
    }
    setError('');
    setFeedback('');
    const res = await authFetch('/api/procedural/scores', {
      method: 'PUT',
      body: JSON.stringify({
        activityId: editCell.activityId,
        studentUserId: editCell.studentId,
        score: Number(editCell.score),
        reason: editCell.reason.trim() || 'Actualización desde planilla',
        observations: editCell.observations.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo guardar la nota.');
      return;
    }
    setEditCell(null);
    if (isRector) {
      const recipients = Array.isArray(json.notifiedRecipients) ? json.notifiedRecipients : [];
      const names = recipients.map((r: { fullName: string; role: string }) => `${r.fullName} (${r.role})`).join(', ');
      setFeedback(
        recipients.length > 0
          ? `Nota actualizada con justificación registrada. Se notificó a: ${names}.`
          : 'Nota actualizada con justificación registrada en la bitácora.'
      );
      if (onNotificationsChanged) onNotificationsChanged();
    } else {
      setFeedback('Nota guardada y registrada en la bitácora inmutable.');
    }
    await loadGradebook();
  };

  const handleToggleAutoEval = async () => {
    if (!gb || !effectiveAssignmentId) return;
    const res = await authFetch('/api/autoeval/assignment-toggle', {
      method: 'PATCH',
      body: JSON.stringify({
        assignmentId: effectiveAssignmentId,
        periodNumber: gb.period.periodNumber,
        enabled: !gb.assignment.autoEvalEnabled,
      }),
    });
    if (!res.ok) {
      setError((await res.json()).error || 'Error cambiando estado de autoevaluación.');
      return;
    }
    setFeedback(
      !gb.assignment.autoEvalEnabled
        ? 'Autoevaluación habilitada para este periodo.'
        : 'Autoevaluación cerrada para este periodo.'
    );
    onRefreshBootstrap();
    await loadGradebook();
  };

  const handleExportCsv = async () => {
    if (!effectiveAssignmentId) return;
    const res = await authFetch(
      `/api/csv/export/gradebook?assignmentId=${effectiveAssignmentId}&periodId=${selectedPeriodId}`
    );
    if (!res.ok) {
      setError('No se pudo exportar la planilla.');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `planilla_${gb?.assignment.courseCode ?? 'curso'}_${gb?.assignment.subjectCode ?? 'mat'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end">
        <div>
          <p className="text-xs text-slate-500">
            Modelo activo: {gb?.model.name ?? 'SIEE Decreto 1290'} · {gb?.model.proceduralWeight ?? 70}% procedimental / {gb?.model.attitudinalWeight ?? 30}% actitudinal
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">
            Planilla integral de evaluación
          </h1>
        </div>
        {activeAssignments.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Seleccionar curso asignado"
                value={activeCourseId}
                onChange={(e) => {
                  const newCourseId = Number(e.target.value);
                  const firstInCourse = activeAssignments.find((a) => a.courseId === newCourseId);
                  if (firstInCourse) onSelectAssignment(firstInCourse.id);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
              >
                {assignedCourses.map((c) => {
                  const cm = bootstrap.campuses.find((x) => x.id === c.campusId);
                  return (
                    <option key={c.id} value={c.id}>
                      Curso {c.code} ({cm?.name ?? 'Sede'} · {c.shift})
                    </option>
                  );
                })}
              </select>
              <select
                aria-label="Seleccionar área o materia asignada"
                value={effectiveAssignmentId}
                onChange={(e) => onSelectAssignment(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
              >
                {subjectsForCourse.map((asg) => {
                  const s = bootstrap.subjects.find((x) => x.id === asg.subjectId);
                  return (
                    <option key={asg.id} value={asg.id}>
                      {s?.name ?? 'Materia'} ({s?.area ?? 'Área'})
                    </option>
                  );
                })}
              </select>
            </div>
            <button
              onClick={handleToggleAutoEval}
              className={`whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                gb?.assignment.autoEvalEnabled
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Autoevaluación: {gb?.assignment.autoEvalEnabled ? 'Habilitada' : 'Cerrada'}
            </button>
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              Exportar CSV
            </button>
            <button
              onClick={() => setShowNewAct(true)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0A5EB0] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#084C8F]"
            >
              <Plus className="h-4 w-4" />
              Nueva actividad
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedback}
        </div>
      )}

      {activeAssignments.length === 0 ? (
        <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] p-8 text-center">
          <h2 className="font-display text-base font-semibold text-[#1A2B6D]">
            Aún no tienes áreas asignadas por Coordinación o Rectoría
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Para abrir la Planilla SIEE y calificar, primero debes contar con una asignación académica de curso y materia. Si eres director de curso, puedes consultar el consolidado general desde la pestaña <strong>Dirección de curso</strong>.
          </p>
        </div>
      ) : loading || !gb ? (
        <div className="h-64 animate-pulse rounded-lg border border-slate-200 bg-white" />
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-3 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Curso <strong className="font-mono text-slate-900">{gb.assignment.courseCode}</strong> ·{' '}
                {gb.assignment.subjectName} · Docente: {gb.assignment.teacherName}
              </span>
              {gb.activities.length > 0 && (
                <button
                  type="button"
                  onClick={handleRebalanceWeights}
                  title="Distribuir 100% equitativamente entre el número de notas"
                  className="inline-flex items-center gap-1 rounded border border-[#C6DCF2] bg-[#EDF5FC] px-2 py-0.5 font-mono text-[11px] font-medium text-[#0A5EB0] hover:bg-[#DDECF9]"
                >
                  <RefreshCw className="h-3 w-3" />
                  {gb.activities.length} nota{gb.activities.length === 1 ? '' : 's'} ·{' '}
                  {(100 / gb.activities.length).toFixed(2).replace(/\.00$/, '')}% c/u (100%)
                </button>
              )}
            </div>
            <span className="font-mono tabular-nums">
              Promedio: {gb.summary.courseAverage?.toFixed(2) ?? '—'} · Aprobados: {gb.summary.passingCount} · En riesgo: {gb.summary.atRiskCount}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                <tr>
                  <th className="sticky left-0 z-10 bg-slate-50 px-4 py-3">Estudiante</th>
                  {gb.activities.map((act) => (
                    <th key={act.id} className="min-w-[140px] px-3 py-3 text-right">
                      <div className="flex items-start justify-end gap-1.5">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-800" title={act.name}>
                            {act.name}
                          </div>
                          <div className="font-mono text-[11px] font-normal text-slate-500">
                            {act.activityType} · {Number(act.weightPercent).toFixed(2).replace(/\.00$/, '')}%
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteActReason('');
                            setDeleteActTarget({
                              id: act.id,
                              name: act.name,
                              scoresCount: act.scoresCount ?? 0,
                            });
                          }}
                          title={`Eliminar actividad "${act.name}"`}
                          className="mt-0.5 shrink-0 rounded p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </th>
                  ))}
                  <th className="bg-slate-100/70 px-3 py-3 text-right">Proc. ({gb.model.proceduralWeight}%)</th>
                  <th className="px-3 py-3 text-right">Hetero</th>
                  <th className="px-3 py-3 text-right">Coeval</th>
                  <th className="px-3 py-3 text-right">Auto adj.</th>
                  <th className="bg-slate-100/70 px-3 py-3 text-right">Act. ({gb.model.attitudinalWeight}%)</th>
                  <th className="px-4 py-3 text-right">Definitiva</th>
                  <th className="px-4 py-3">Desempeño</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gb.rows.map((row) => (
                  <tr key={row.studentId} className="hover:bg-slate-50">
                    <td className="sticky left-0 z-10 bg-white px-4 py-2.5">
                      <div className="font-medium text-slate-900">{row.fullName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{row.documentNumber}</div>
                    </td>
                    {gb.activities.map((act) => {
                      const entry = row.activityScores[act.id];
                      return (
                        <td key={act.id} className="px-3 py-2 text-right">
                          <button
                            onClick={() =>
                              setEditCell({
                                activityId: act.id,
                                activityName: act.name,
                                studentId: row.studentId,
                                studentName: row.fullName,
                                currentScore: entry ? String(entry.score) : 'Sin nota',
                                score: entry ? String(entry.score) : '3.0',
                                reason: '',
                                observations: entry?.observations ?? '',
                              })
                            }
                            className={`rounded px-2 py-1 font-mono text-sm tabular-nums transition-colors hover:bg-[#EDF5FC] hover:text-[#0A5EB0] ${
                              entry
                                ? entry.score < gb.model.passThreshold
                                  ? 'font-medium text-red-700'
                                  : 'text-slate-900'
                                : 'text-slate-400'
                            }`}
                          >
                            {entry ? entry.score.toFixed(1) : '—'}
                          </button>
                        </td>
                      );
                    })}
                    <td className="bg-slate-50/70 px-3 py-2.5 text-right font-mono font-medium tabular-nums text-slate-900">
                      {row.procedural !== null ? row.procedural.toFixed(1) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                      {row.hetero.toFixed(1)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                      {row.coeval !== null ? row.coeval.toFixed(1) : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                      {row.autoAdjusted !== null ? row.autoAdjusted.toFixed(1) : 'Pend.'}
                    </td>
                    <td className="bg-slate-50/70 px-3 py-2.5 text-right font-mono font-medium tabular-nums text-slate-900">
                      {row.attitudinal !== null ? row.attitudinal.toFixed(1) : '—'}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono text-base font-semibold tabular-nums ${
                        row.finalGrade !== null && row.finalGrade < gb.model.passThreshold
                          ? 'text-red-700'
                          : 'text-[#0A5EB0]'
                      }`}
                    >
                      {row.finalGrade !== null ? row.finalGrade.toFixed(1) : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium text-slate-700">
                      {row.performanceLevel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500">
            Haz clic en cualquier celda de actividad para registrar o ajustar la nota con motivo obligatorio en bitácora.
          </div>
        </div>
      )}

      {/* Modal: Nueva actividad */}
      {showNewAct && (() => {
        const nextCount = (gb?.activities.length ?? 0) + 1;
        const previewWeights = computeEqualWeights(nextCount);
        const eachPct = previewWeights[0] ?? 100;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
            <form
              onSubmit={handleCreateActivity}
              className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  Nueva actividad procedimental
                </h3>
                <button type="button" onClick={() => setShowNewAct(false)} className="text-slate-500 hover:text-slate-800">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-700">Nombre de la actividad</label>
                <input
                  required
                  value={actName}
                  onChange={(e) => setActName(e.target.value)}
                  placeholder="Ej. Taller 2: Ecuaciones lineales"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-700">Tipo</label>
                  <select
                    value={actType}
                    onChange={(e) => setActType(e.target.value as typeof actType)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                  >
                    <option value="TALLER">Taller</option>
                    <option value="EVALUACION">Evaluación</option>
                    <option value="TAREA">Tarea</option>
                    <option value="QUIZ">Quiz</option>
                    <option value="ACTIVIDAD">Actividad</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700">Fecha</label>
                  <input
                    required
                    type="date"
                    value={actDate}
                    onChange={(e) => setActDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                  />
                </div>
              </div>
              <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-3.5 py-2.5 text-xs text-[#1A2B6D]">
                <strong>Porcentaje automático equitativo:</strong> con {nextCount}{' '}
                {nextCount === 1 ? 'actividad' : 'actividades'} en este periodo, cada nota valdrá{' '}
                <strong className="font-mono">{eachPct.toFixed(2).replace(/\.00$/, '')}%</strong> del componente procedimental (suma exacta: 100%).
              </div>
              <div>
                <label className="text-xs font-medium text-slate-700">Observaciones</label>
                <textarea
                  rows={2}
                  value={actObs}
                  onChange={(e) => setActObs(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewAct(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]"
                >
                  <Save className="h-4 w-4" />
                  Guardar actividad
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Modal: Eliminar actividad (confirmación in-app + justificación Rector) */}
      {deleteActTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <form
            onSubmit={handleConfirmDeleteActivity}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-slate-900">
                Eliminar actividad
              </h3>
              <button type="button" onClick={() => setDeleteActTarget(null)} className="text-slate-500 hover:text-slate-800">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-600">
              ¿Deseas eliminar <strong className="text-slate-900">&ldquo;{deleteActTarget.name}&rdquo;</strong> de la Planilla SIEE?{' '}
              {deleteActTarget.scoresCount > 0 && (
                <span>
                  Tiene <strong className="font-mono text-red-700">{deleteActTarget.scoresCount}</strong> nota(s) registrada(s) que dejarán de computarse.{' '}
                </span>
              )}
              Los porcentajes de las actividades restantes se recalcularán automáticamente para sumar 100%.
            </p>
            {isRector && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                  <Bell className="h-3.5 w-3.5" /> Justificación obligatoria (Rectoría)
                </div>
                <textarea
                  required
                  minLength={10}
                  rows={2}
                  value={deleteActReason}
                  onChange={(e) => setDeleteActReason(e.target.value)}
                  placeholder="Explica por qué se elimina esta actividad (mín. 10 caracteres). Se notificará al docente y al coordinador."
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteActTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={deletingAct}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deletingAct ? 'Eliminando...' : isRector ? 'Eliminar y notificar' : 'Sí, eliminar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Ajuste de nota con trazabilidad y justificación obligatoria para Rector */}
      {editCell && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleSaveScore}
            className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-slate-900">
                Calificar / ajustar nota
              </h3>
              <button type="button" onClick={() => setEditCell(null)} className="text-slate-500 hover:text-slate-800">
                <X className="h-5 w-5" />
              </button>
            </div>

            {isRector && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                  <Bell className="h-3.5 w-3.5" /> Cambio de nota por Rectoría con notificación automática
                </div>
                <p className="text-[11px] leading-relaxed text-amber-900">
                  Debes escribir una justificación detallada (mín. 10 caracteres). Se notificará automáticamente a:
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {(gb?.notificationRecipients ?? []).filter((r) => r.userId !== user.id).length > 0 ? (
                    (gb?.notificationRecipients ?? [])
                      .filter((r) => r.userId !== user.id)
                      .map((r) => (
                        <span
                          key={r.userId}
                          className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-medium text-[#1A2B6D]"
                        >
                          {r.fullName} ({r.role})
                        </span>
                      ))
                  ) : (
                    <span className="text-[10px] text-amber-800">Docente asignado y coordinador encargado (cuando estén registrados).</span>
                  )}
                </div>
              </div>
            )}

            <div className="text-xs text-slate-600">
              <div><strong>Estudiante:</strong> {editCell.studentName}</div>
              <div><strong>Actividad:</strong> {editCell.activityName}</div>
              <div><strong>Valor anterior:</strong> <span className="font-mono">{editCell.currentScore}</span></div>
            </div>
            <div>
              <label className="text-xs font-medium text-slate-700">
                Nueva nota ({gb?.model.scaleMin ?? 1.0} – {gb?.model.scaleMax ?? 5.0})
              </label>
              <input
                required
                type="number"
                step="0.1"
                min={gb?.model.scaleMin ?? 1.0}
                max={gb?.model.scaleMax ?? 5.0}
                value={editCell.score}
                onChange={(e) => setEditCell({ ...editCell, score: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base focus:border-[#0A5EB0] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-700">
                {isRector
                  ? 'Justificación obligatoria del Rector (mín. 10 caracteres)'
                  : 'Motivo del registro o ajuste (bitácora)'}
              </label>
              <textarea
                required
                rows={isRector ? 3 : 2}
                minLength={isRector ? 10 : 3}
                value={editCell.reason}
                onChange={(e) => setEditCell({ ...editCell, reason: e.target.value })}
                placeholder={
                  isRector
                    ? 'Ej. Revisión de segundo evaluador autorizada por Consejo Académico tras reclamación del acudiente.'
                    : 'Ej. Corrección de punto 4 revisada con el estudiante'
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-700">Observación pedagógica</label>
              <textarea
                rows={2}
                value={editCell.observations}
                onChange={(e) => setEditCell({ ...editCell, observations: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditCell(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]"
              >
                {isRector ? 'Guardar cambio y notificar' : 'Guardar cambio'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
