import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, XCircle, Plus } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { AcademicBootstrap, AppUser } from '../types.ts';

interface HeteroEventRow {
  id: number;
  studentName: string;
  causeName: string | null;
  eventDate: string;
  classTopic: string;
  discountApplied: number;
  isManualAdjustment: boolean;
  justification: string;
  active: boolean;
  createdBy: string;
}

interface EnvLogRow {
  id: number;
  courseCode: string;
  criterionName: string;
  logDate: string;
  classTopic: string;
  status: 'VERDE' | 'AMARILLO' | 'ROJO';
  coevalImpact: number;
  observations: string;
  createdBy: string;
}

export function ConvivenciaView({
  bootstrap,
  user,
  selectedAssignmentId,
  selectedPeriodId,
  onSelectAssignment,
  onRefreshBootstrap,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  selectedAssignmentId: number;
  selectedPeriodId: number;
  onSelectAssignment: (id: number) => void;
  onRefreshBootstrap: () => void;
}) {
  const role = normalizeRole(user.role);
  const allowedAssignments = bootstrap.teacherAssignments.filter(
    (a) => a.active && (role !== 'DOCENTE' || a.teacherUserId === user.id)
  );
  const [subTab, setSubTab] = useState<'hetero' | 'coeval' | 'semaforo' | 'autoeval'>('hetero');
  const [events, setEvents] = useState<HeteroEventRow[]>([]);
  const [coeval, setCoeval] = useState<{
    indicators: Array<{ id: number; name: string; description: string; weightPercent: number }>;
    records: Array<{ id: number; indicatorName: string; recordDate: string; classTopic: string; score: number; observations: string; createdBy: string }>;
  }>({ indicators: [], records: [] });
  const [envData, setEnvData] = useState<{
    criteria: Array<{ id: number; name: string; description: string }>;
    logs: EnvLogRow[];
  }>({ criteria: [], logs: [] });
  const [rubrics, setRubrics] = useState<Array<{ id: number; criterion: string; description: string; weightPercent: number }>>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // Hetero form
  const [stuId, setStuId] = useState('');
  const [causeId, setCauseId] = useState('');
  const [discount, setDiscount] = useState('0.25');
  const [evDate, setEvDate] = useState(new Date().toISOString().slice(0, 10));
  const [topic, setTopic] = useState('');
  const [justification, setJustification] = useState('');
  const [newCauseName, setNewCauseName] = useState('');
  const [newCauseDiscount, setNewCauseDiscount] = useState('0.20');

  // Coeval form
  const [indName, setIndName] = useState('');
  const [indWeight, setIndWeight] = useState('25');
  const [selIndId, setSelIndId] = useState('');
  const [coevalScore, setCoevalScore] = useState('4.2');
  const [coevalObs, setCoevalObs] = useState('');

  // Env form
  const [selCritId, setSelCritId] = useState('');
  const [envStatus, setEnvStatus] = useState<'VERDE' | 'AMARILLO' | 'ROJO'>('VERDE');
  const [envObs, setEnvObs] = useState('');

  // Rubric form
  const [rubCrit, setRubCrit] = useState('');
  const [rubDesc, setRubDesc] = useState('');
  const [rubWeight, setRubWeight] = useState('25');

  const assignment = bootstrap.teacherAssignments.find((a) => a.id === selectedAssignmentId);
  const enrolledIds = new Set(
    bootstrap.enrollments
      .filter((e) => e.courseId === assignment?.courseId && e.status === 'ACTIVA')
      .map((e) => e.studentUserId)
  );
  const courseStudents = bootstrap.users.filter((u) => enrolledIds.has(u.id));

  const loadAll = useCallback(async () => {
    if (!selectedAssignmentId || !selectedPeriodId) return;
    setErr('');
    try {
      const [hRes, cRes, eRes, gRes] = await Promise.all([
        authFetch(`/api/hetero/events?assignmentId=${selectedAssignmentId}&periodId=${selectedPeriodId}`),
        authFetch(`/api/coeval?assignmentId=${selectedAssignmentId}&periodId=${selectedPeriodId}`),
        authFetch(`/api/environmental?assignmentId=${selectedAssignmentId}&periodId=${selectedPeriodId}`),
        authFetch(`/api/gradebook?assignmentId=${selectedAssignmentId}&periodId=${selectedPeriodId}`),
      ]);
      if (hRes.ok) setEvents(await hRes.json());
      if (cRes.ok) {
        const cj = await cRes.json();
        setCoeval(cj);
        if (!selIndId && cj.indicators[0]) setSelIndId(String(cj.indicators[0].id));
      }
      if (eRes.ok) {
        const ej = await eRes.json();
        setEnvData(ej);
        if (!selCritId && ej.criteria[0]) setSelCritId(String(ej.criteria[0].id));
      }
      if (gRes.ok) {
        const gj = await gRes.json();
        setRubrics(gj.rubrics || []);
      }
    } catch {
      setErr('Error cargando módulos actitudinales.');
    }
  }, [selectedAssignmentId, selectedPeriodId, selCritId, selIndId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleLogHetero = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    const res = await authFetch('/api/hetero/events', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: selectedAssignmentId,
        periodId: selectedPeriodId,
        studentUserId: Number(stuId),
        causeId: causeId ? Number(causeId) : null,
        eventDate: evDate,
        classTopic: topic,
        discountApplied: Number(discount),
        isManualAdjustment: !causeId,
        justification,
      }),
    });
    if (!res.ok) {
      setErr((await res.json()).error || 'No se pudo registrar la causal.');
      return;
    }
    setTopic('');
    setJustification('');
    setMsg('Causal de heteroevaluación registrada en el historial.');
    await loadAll();
  };

  const handleCreateCause = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/hetero/causes', {
      method: 'POST',
      body: JSON.stringify({
        institutionId: bootstrap.institutions[0].id,
        code: newCauseName.slice(0, 5).toUpperCase().replace(/\s+/g, ''),
        name: newCauseName,
        defaultDiscount: Number(newCauseDiscount),
      }),
    });
    if (res.ok) {
      setNewCauseName('');
      setMsg('Nueva causal personalizada creada.');
      onRefreshBootstrap();
    }
  };

  const handleCreateCoevalRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/coeval/records', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: selectedAssignmentId,
        periodId: selectedPeriodId,
        indicatorId: Number(selIndId),
        studentUserId: null,
        recordDate: evDate,
        classTopic: topic,
        score: Number(coevalScore),
        observations: coevalObs,
      }),
    });
    if (!res.ok) {
      setErr((await res.json()).error || 'No se pudo registrar la coevaluación.');
      return;
    }
    setCoevalObs('');
    setMsg('Evaluación grupal de coevaluación guardada.');
    await loadAll();
  };

  const handleCreateIndicator = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/coeval/indicators', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: selectedAssignmentId,
        name: indName,
        weightPercent: Number(indWeight),
      }),
    });
    if (res.ok) {
      setIndName('');
      setMsg('Indicador de coevaluación creado.');
      await loadAll();
    }
  };

  const handleCreateEnvLog = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/environmental/logs', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: selectedAssignmentId,
        periodId: selectedPeriodId,
        criterionId: Number(selCritId),
        logDate: evDate,
        classTopic: topic,
        status: envStatus,
        observations: envObs,
      }),
    });
    if (!res.ok) {
      setErr((await res.json()).error || 'No se pudo registrar el semáforo ambiental.');
      return;
    }
    setEnvObs('');
    setMsg(`Semáforo ambiental registrado (${envStatus}) con impacto automático en coevaluación.`);
    await loadAll();
  };

  const handleCreateRubric = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/autoeval/rubrics', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: selectedAssignmentId,
        criterion: rubCrit,
        description: rubDesc,
        weightPercent: Number(rubWeight),
      }),
    });
    if (res.ok) {
      setRubCrit('');
      setRubDesc('');
      setMsg('Rúbrica de autoevaluación agregada.');
      await loadAll();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs text-slate-500">
            Componente actitudinal SIEE · Heteroevaluación, coevaluación, autoevaluación y semáforo
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">
            Evaluación actitudinal y convivencia
          </h1>
        </div>
        <select
          value={selectedAssignmentId}
          onChange={(e) => onSelectAssignment(Number(e.target.value))}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
        >
          {allowedAssignments.length === 0 && (
            <option value={0}>Sin áreas asignadas</option>
          )}
          {allowedAssignments.map((asg) => {
            const c = bootstrap.courses.find((x) => x.id === asg.courseId);
            const s = bootstrap.subjects.find((x) => x.id === asg.subjectId);
            return (
              <option key={asg.id} value={asg.id}>
                Curso {c?.code} — {s?.name}
              </option>
            );
          })}
        </select>
      </div>

      {/* Sub-navigation segmented buttons */}
      <div className="flex flex-wrap gap-1 rounded-lg bg-slate-200/70 p-1">
        {(
          [
            ['hetero', 'Heteroevaluación'],
            ['coeval', 'Coevaluación grupal'],
            ['semaforo', 'Semáforo ambiental'],
            ['autoeval', 'Rúbricas autoevaluación'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => {
              setSubTab(key);
              setMsg('');
              setErr('');
            }}
            className={`whitespace-nowrap rounded-md px-3.5 py-2 text-sm font-medium transition-colors ${
              subTab === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {err && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">{err}</div>}
      {msg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">{msg}</div>}

      {subTab === 'hetero' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-1">
            <form onSubmit={handleLogHetero} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Aplicar causal o ajuste manual
              </h2>
              <p className="text-xs text-slate-500">
                Inicia en 5.0 por periodo. Usa descuento negativo para ajuste positivo justificado.
              </p>
              <select
                required
                value={stuId}
                onChange={(e) => setStuId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Selecciona estudiante...</option>
                {courseStudents.map((s) => (
                  <option key={s.id} value={s.id}>{s.fullName}</option>
                ))}
              </select>
              <select
                value={causeId}
                onChange={(e) => {
                  setCauseId(e.target.value);
                  const found = bootstrap.heteroCauses.find((c) => c.id === Number(e.target.value));
                  if (found) setDiscount(String(found.defaultDiscount));
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Ajuste manual personalizado</option>
                {bootstrap.heteroCauses
                  .filter((c) => c.active)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (-{c.defaultDiscount})
                    </option>
                  ))}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="0.05"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  placeholder="Descuento"
                />
                <input
                  type="date"
                  value={evDate}
                  onChange={(e) => setEvDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Tema o clase"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <textarea
                required
                rows={2}
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                placeholder="Justificación obligatoria del llamado o ajuste"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="w-full rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]"
              >
                Registrar evento
              </button>
            </form>

            <form onSubmit={handleCreateCause} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">Nueva causal personalizable</h3>
              <input
                required
                value={newCauseName}
                onChange={(e) => setNewCauseName(e.target.value)}
                placeholder="Ej. Incumplimiento de bata de taller"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.05"
                  value={newCauseDiscount}
                  onChange={(e) => setNewCauseDiscount(e.target.value)}
                  className="w-28 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                <button type="submit" className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  <Plus className="h-4 w-4" />
                  Agregar
                </button>
              </div>
            </form>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Historial de llamados y descuentos ({events.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {events.length === 0 ? (
                <div className="px-5 py-8 text-center text-sm text-slate-500">
                  No hay eventos de heteroevaluación en este periodo.
                </div>
              ) : (
                events.map((ev) => (
                  <div key={ev.id} className="flex items-start justify-between gap-4 px-5 py-3.5">
                    <div>
                      <div className="text-sm font-medium text-slate-900">
                        {ev.studentName}
                        <span className="mx-2 text-slate-300">·</span>
                        <span className="text-slate-700">{ev.causeName ?? 'Ajuste manual'}</span>
                        {!ev.active && (
                          <span className="ml-2 text-xs font-normal text-slate-400">(Anulado)</span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-600">{ev.justification}</div>
                      <div className="mt-1 font-mono text-[11px] text-slate-500">
                        {ev.eventDate} · {ev.classTopic || 'Clase general'} · {ev.createdBy}
                      </div>
                    </div>
                    <div className="shrink-0 font-mono text-sm font-semibold tabular-nums text-red-700">
                      {ev.discountApplied >= 0 ? `-${ev.discountApplied.toFixed(2)}` : `+${Math.abs(ev.discountApplied).toFixed(2)}`}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'coeval' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6">
            <form onSubmit={handleCreateCoevalRecord} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Registrar disciplina grupal
              </h2>
              <select
                required
                value={selIndId}
                onChange={(e) => setSelIndId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                {coeval.indicators.map((ind) => (
                  <option key={ind.id} value={ind.id}>
                    {ind.name} ({ind.weightPercent}%)
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="0.1"
                  min="1"
                  max="5"
                  value={coevalScore}
                  onChange={(e) => setCoevalScore(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                <input
                  type="date"
                  value={evDate}
                  onChange={(e) => setEvDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <input
                value={coevalObs}
                onChange={(e) => setCoevalObs(e.target.value)}
                placeholder="Observaciones del aula"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button type="submit" className="w-full rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]">
                Guardar evaluación grupal
              </button>
            </form>

            <form onSubmit={handleCreateIndicator} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">Nuevo indicador</h3>
              <input
                required
                value={indName}
                onChange={(e) => setIndName(e.target.value)}
                placeholder="Ej. Participación respetuosa"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={indWeight}
                  onChange={(e) => setIndWeight(e.target.value)}
                  className="w-24 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
                <button type="submit" className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  Crear indicador
                </button>
              </div>
            </form>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Registros de coevaluación ({coeval.records.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {coeval.records.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900">{r.indicatorName}</div>
                    <div className="text-xs text-slate-500">
                      {r.recordDate} · {r.observations || 'Sin observación'} · {r.createdBy}
                    </div>
                  </div>
                  <div className="font-mono text-base font-semibold tabular-nums text-slate-900">
                    {r.score.toFixed(1)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'semaforo' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <form onSubmit={handleCreateEnvLog} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Registrar semáforo ambiental
            </h2>
            <select
              required
              value={selCritId}
              onChange={(e) => setSelCritId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {envData.criteria.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <div className="grid grid-cols-3 gap-2">
              {(['VERDE', 'AMARILLO', 'ROJO'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setEnvStatus(st)}
                  className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${
                    envStatus === st
                      ? st === 'VERDE'
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                        : st === 'AMARILLO'
                          ? 'border-amber-500 bg-amber-50 text-amber-800'
                          : 'border-red-500 bg-red-50 text-red-800'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {st === 'VERDE' && <CheckCircle2 className="h-3.5 w-3.5" />}
                  {st === 'AMARILLO' && <AlertTriangle className="h-3.5 w-3.5" />}
                  {st === 'ROJO' && <XCircle className="h-3.5 w-3.5" />}
                  {st}
                </button>
              ))}
            </div>
            <input
              type="date"
              value={evDate}
              onChange={(e) => setEvDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <textarea
              rows={2}
              value={envObs}
              onChange={(e) => setEnvObs(e.target.value)}
              placeholder="Estado de aseo, orden o equipos"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button type="submit" className="w-full rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]">
              Guardar registro
            </button>
          </form>

          <div className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Historial del semáforo ambiental ({envData.logs.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {envData.logs.map((l) => (
                <div key={l.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                      {l.status === 'VERDE' && <CheckCircle2 className="h-4 w-4 text-emerald-700" />}
                      {l.status === 'AMARILLO' && <AlertTriangle className="h-4 w-4 text-amber-700" />}
                      {l.status === 'ROJO' && <XCircle className="h-4 w-4 text-red-700" />}
                      <span>{l.status}</span>
                      <span className="text-slate-300">·</span>
                      <span>{l.criterionName}</span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {l.logDate} · Curso {l.courseCode} · {l.observations || 'Sin observación'}
                    </div>
                  </div>
                  <div className="font-mono text-xs font-semibold tabular-nums text-slate-700">
                    Impacto {l.coevalImpact >= 0 ? `+${l.coevalImpact.toFixed(1)}` : l.coevalImpact.toFixed(1)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'autoeval' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <form onSubmit={handleCreateRubric} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Nueva rúbrica de autoevaluación
            </h2>
            <input
              required
              value={rubCrit}
              onChange={(e) => setRubCrit(e.target.value)}
              placeholder="Criterio (ej. Participación activa)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <textarea
              rows={2}
              value={rubDesc}
              onChange={(e) => setRubDesc(e.target.value)}
              placeholder="Descripción observable para el estudiante"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              min="1"
              max="100"
              value={rubWeight}
              onChange={(e) => setRubWeight(e.target.value)}
              placeholder="Peso %"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <button type="submit" className="w-full rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]">
              Agregar rúbrica
            </button>
          </form>

          <div className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Rúbricas activas ({rubrics.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {rubrics.map((rub) => (
                <div key={rub.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900">{rub.criterion}</div>
                    <div className="text-xs text-slate-500">{rub.description}</div>
                  </div>
                  <div className="font-mono text-sm tabular-nums text-slate-700">
                    {rub.weightPercent}%
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
