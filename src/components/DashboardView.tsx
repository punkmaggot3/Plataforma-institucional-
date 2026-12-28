import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { AcademicBootstrap, AuditLogRow, DiagnosticAnalytics } from '../types.ts';

interface DashboardData {
  period?: { id: number; name: string; periodNumber: number; academicYear: number };
  kpis: {
    activeStudents: number;
    activeAssignments: number;
    questionBankCount: number;
    institutionalAverage: number | null;
    diagnosticAverage: number;
    diagnosticAttempts: number;
  };
  courseSummaries: Array<{
    assignmentId: number;
    courseCode: string;
    subjectName: string;
    teacherName: string;
    studentCount: number;
    courseAverage: number | null;
    passingCount: number;
    atRiskCount: number;
  }>;
  trafficSummary: { VERDE: number; AMARILLO: number; ROJO: number };
  diagnosticWeaknesses: DiagnosticAnalytics;
  recentAuditLogs: AuditLogRow[];
}

export function DashboardView({
  bootstrap,
  selectedPeriodId,
  onNavigate,
}: {
  bootstrap: AcademicBootstrap;
  selectedPeriodId: number;
  onNavigate: (tab: string) => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [campusId, setCampusId] = useState('');
  const [shift, setShift] = useState('');
  const [gradeId, setGradeId] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const qs = new URLSearchParams();
    qs.set('periodId', String(selectedPeriodId));
    if (campusId) qs.set('campusId', campusId);
    if (shift) qs.set('shift', shift);
    if (gradeId) qs.set('gradeId', gradeId);

    authFetch(`/api/dashboard?${qs.toString()}`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json()).error || 'Error cargando indicadores');
        return r.json();
      })
      .then((json: DashboardData) => {
        if (active) setData(json);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedPeriodId, campusId, shift, gradeId]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-24 animate-pulse rounded-lg border border-slate-200 bg-white" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="h-72 animate-pulse rounded-lg border border-slate-200 bg-white" />
          <div className="h-72 animate-pulse rounded-lg border border-slate-200 bg-white" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        {error || 'No fue posible cargar el panel institucional.'}
      </div>
    );
  }

  const inst = bootstrap.institutions[0];
  const courseChartData = data.courseSummaries
    .filter((c) => c.courseAverage !== null)
    .map((c) => ({
      name: `${c.courseCode} ${c.subjectName.slice(0, 3).toUpperCase()}`,
      promedio: c.courseAverage,
      riesgo: c.atRiskCount,
    }));

  const weaknessChartData = data.diagnosticWeaknesses.byCompetency.map((w) => ({
    name: w.name,
    acierto: w.accuracyPct,
    debilidad: w.weaknessPct,
  }));

  const totalTraffic =
    data.trafficSummary.VERDE + data.trafficSummary.AMARILLO + data.trafficSummary.ROJO;

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500">
            {inst?.city}, {inst?.department} · DANE {inst?.daneCode} · {data.period?.name ?? 'Periodo actual'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
            Panel académico institucional
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {bootstrap.campuses.length > 1 && (
            <select
              value={campusId}
              onChange={(e) => setCampusId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-700"
            >
              <option value="">Todas las sedes</option>
              {bootstrap.campuses.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          )}
          <select
            value={shift}
            onChange={(e) => setShift(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-700"
          >
            <option value="">Todas las jornadas</option>
            <option value="Mañana">Mañana</option>
            <option value="Tarde">Tarde</option>
            <option value="Única">Única</option>
          </select>
          <select
            value={gradeId}
            onChange={(e) => setGradeId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-700"
          >
            <option value="">Todos los grados</option>
            {bootstrap.grades.map((g) => (
              <option key={g.id} value={g.id}>Grado {g.code}°</option>
            ))}
          </select>
          <button
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#084C8F]"
          >
            Ver estadísticas
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* KPI Row — Single elevation flat surface */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Estudiantes activos</div>
          <div className="mt-2 font-mono text-3xl font-semibold tabular-nums text-slate-900">
            {data.kpis.activeStudents}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {data.kpis.activeAssignments} asignaciones activas
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Promedio general SIEE</div>
          <div className="mt-2 font-mono text-3xl font-semibold tabular-nums text-slate-900">
            {data.kpis.institutionalAverage !== null ? data.kpis.institutionalAverage.toFixed(2) : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">Escala 1.0 a 5.0 · Decreto 1290</div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Diagnóstico DBA promedio</div>
          <div className="mt-2 font-mono text-3xl font-semibold tabular-nums text-slate-900">
            {data.kpis.diagnosticAttempts > 0 ? data.kpis.diagnosticAverage.toFixed(2) : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {data.kpis.diagnosticAttempts} pruebas · {data.kpis.questionBankCount} preguntas
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Semáforo ambiental ({totalTraffic})</div>
          <div className="mt-3 flex items-center gap-4 font-mono text-sm tabular-nums">
            <span className="inline-flex items-center gap-1 text-emerald-700" title="Verde">
              <CheckCircle2 className="h-4 w-4" />
              {data.trafficSummary.VERDE}
            </span>
            <span className="inline-flex items-center gap-1 text-amber-700" title="Amarillo">
              <AlertTriangle className="h-4 w-4" />
              {data.trafficSummary.AMARILLO}
            </span>
            <span className="inline-flex items-center gap-1 text-red-700" title="Rojo">
              <XCircle className="h-4 w-4" />
              {data.trafficSummary.ROJO}
            </span>
          </div>
          <div className="mt-2 text-xs text-slate-500">Verde · Amarillo · Rojo</div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Comparativo de cursos
              </h2>
              <p className="text-xs text-slate-500">Promedio definitivo SIEE por curso y materia</p>
            </div>
            <span className="font-mono text-xs text-slate-500">Umbral 3.0</span>
          </div>
          <div className="h-64 w-full">
            {courseChartData.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-slate-500">
                Sin calificaciones registradas en este periodo.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={courseChartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#475569' }} />
                  <YAxis domain={[0, 5]} tick={{ fontSize: 12, fill: '#475569' }} />
                  <Tooltip
                    formatter={(val: unknown) => [Number(val).toFixed(2), 'Promedio']}
                    contentStyle={{ borderColor: '#E2E8F0', borderRadius: 8, fontSize: 12 }}
                  />
                  <Bar dataKey="promedio" radius={[4, 4, 0, 0]} maxBarSize={48}>
                    {courseChartData.map((entry, idx) => (
                      <Cell
                        key={idx}
                        fill={(entry.promedio ?? 0) >= 3.0 ? '#0A5EB0' : '#DC2626'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Debilidades por competencia DBA
              </h2>
              <p className="text-xs text-slate-500">Porcentaje de error en pruebas diagnósticas MEN</p>
            </div>
            <button
              onClick={() => onNavigate('questions')}
              className="whitespace-nowrap text-xs font-medium text-[#0A5EB0] hover:underline"
            >
              Ver detalle
            </button>
          </div>
          <div className="h-64 w-full">
            {weaknessChartData.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-slate-500">
                Sin intentos diagnósticos registrados todavía.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={weaknessChartData}
                  layout="vertical"
                  margin={{ top: 8, right: 20, left: 20, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 12, fill: '#475569' }} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={140}
                    tick={{ fontSize: 11, fill: '#334155' }}
                  />
                  <Tooltip
                    formatter={(val: unknown) => [`${val}%`, 'Porcentaje de error']}
                    contentStyle={{ borderColor: '#E2E8F0', borderRadius: 8, fontSize: 12 }}
                  />
                  <Bar dataKey="debilidad" radius={[0, 4, 4, 0]} maxBarSize={26}>
                    {weaknessChartData.map((entry, idx) => (
                      <Cell
                        key={idx}
                        fill={
                          entry.debilidad >= 45
                            ? '#DC2626'
                            : entry.debilidad >= 25
                              ? '#D97706'
                              : '#15803D'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Courses Summary Table */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Resumen por curso y asignación
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
              <tr>
                <th className="px-6 py-3">Curso</th>
                <th className="px-4 py-3">Materia</th>
                <th className="px-4 py-3">Docente</th>
                <th className="px-4 py-3 text-right">Estudiantes</th>
                <th className="px-4 py-3 text-right">Aprobados</th>
                <th className="px-4 py-3 text-right">En riesgo</th>
                <th className="px-6 py-3 text-right">Promedio</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.courseSummaries.map((c) => (
                <tr key={c.assignmentId} className="hover:bg-slate-50">
                  <td className="px-6 py-3 font-mono font-medium text-slate-900">{c.courseCode}</td>
                  <td className="px-4 py-3 text-slate-800">{c.subjectName}</td>
                  <td className="px-4 py-3 text-slate-600">{c.teacherName}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                    {c.studentCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                    {c.passingCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-red-700">
                    {c.atRiskCount}
                  </td>
                  <td className="px-6 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                    {c.courseAverage !== null ? c.courseAverage.toFixed(2) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Audit Activity */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Últimos movimientos en bitácora
          </h2>
          <button
            onClick={() => onNavigate('audit')}
            className="whitespace-nowrap text-xs font-medium text-[#0A5EB0] hover:underline"
          >
            Ver bitácora completa
          </button>
        </div>
        <div className="divide-y divide-slate-100">
          {data.recentAuditLogs.slice(0, 6).map((log) => (
            <div key={log.id} className="flex flex-col justify-between gap-1 px-6 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0">
                <div className="text-sm text-slate-900">
                  <span className="font-medium">{log.action.replaceAll('_', ' ')}</span>
                  <span className="mx-2 text-slate-300">·</span>
                  <span className="text-slate-600">{log.newValue || log.reason}</span>
                </div>
                <div className="text-xs text-slate-500">
                  {log.performedByEmail}
                  {log.reason && log.newValue ? ` · Motivo: ${log.reason}` : ''}
                </div>
              </div>
              <div className="shrink-0 font-mono text-xs tabular-nums text-slate-500">
                {new Date(log.createdAt).toLocaleString('es-CO', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
