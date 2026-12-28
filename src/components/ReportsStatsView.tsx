import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Plus, Trash2 } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type {
  AcademicBootstrap,
  AppUser,
  DiagnosticAnalytics,
  DiagnosticTestRow,
  ExternalAverageRow,
  WeaknessStat,
} from '../types.ts';

type TaxonomyTab = 'competency' | 'dba' | 'component' | 'level' | 'evidence' | 'area';

export function ReportsStatsView({
  bootstrap,
  user,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
}) {
  const role = normalizeRole(user.role);
  const isRector = role === 'RECTOR';
  const isCoord = role === 'COORDINADOR';
  const isStudent = role === 'ESTUDIANTE';

  const [campusId, setCampusId] = useState<string>(isCoord && user.campusId ? String(user.campusId) : '');
  const [shift, setShift] = useState<string>('');
  const [gradeId, setGradeId] = useState<string>(role === 'DOCENTE' && user.assignedGradeId ? String(user.assignedGradeId) : '');
  const [selectedCourseIds, setSelectedCourseIds] = useState<number[]>([]);
  const [studentId, setStudentId] = useState<string>('');
  const [testId, setTestId] = useState<string>('');

  const [analytics, setAnalytics] = useState<DiagnosticAnalytics | null>(null);
  const [tests, setTests] = useState<DiagnosticTestRow[]>([]);
  const [externalRows, setExternalRows] = useState<ExternalAverageRow[]>([]);
  const [taxonomyTab, setTaxonomyTab] = useState<TaxonomyTab>('competency');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // External average form
  const [extLabel, setExtLabel] = useState('');
  const [extScope, setExtScope] = useState<'GRADO' | 'CURSO' | 'SEDE' | 'JORNADA' | 'ESTUDIANTE'>('GRADO');
  const [extGrade, setExtGrade] = useState('7');
  const [extCourse, setExtCourse] = useState('');
  const [extCampusId, setExtCampusId] = useState<string>(isCoord && user.campusId ? String(user.campusId) : String(bootstrap.campuses[0]?.id ?? ''));
  const [extShift, setExtShift] = useState('Mañana');
  const [extStudentId, setExtStudentId] = useState('');
  const [extArea, setExtArea] = useState('GLOBAL');
  const [extScore, setExtScore] = useState('');
  const [extScaleMax, setExtScaleMax] = useState('5');
  const [extDate, setExtDate] = useState(() => new Date().toISOString().slice(0, 10));

  const visibleCourses = bootstrap.courses.filter((c) => {
    if (campusId && c.campusId !== Number(campusId)) return false;
    if (gradeId && c.gradeId !== Number(gradeId)) return false;
    if (shift && c.shift !== shift) return false;
    return true;
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (campusId) qs.set('campusId', campusId);
      if (gradeId) qs.set('gradeId', gradeId);
      if (shift) qs.set('shift', shift);
      if (selectedCourseIds.length > 0) qs.set('courseIds', selectedCourseIds.join(','));
      if (studentId) qs.set('studentId', studentId);
      if (testId) qs.set('testId', testId);

      const [repRes, testsRes, extRes] = await Promise.all([
        authFetch(`/api/reports/analytics?${qs.toString()}`),
        authFetch('/api/diagnostic/tests'),
        authFetch('/api/external-averages'),
      ]);

      if (!repRes.ok) {
        throw new Error((await repRes.json()).error || 'No se pudieron cargar los informes.');
      }
      setAnalytics(await repRes.json());
      if (testsRes.ok) setTests(await testsRes.json());
      if (extRes.ok) setExternalRows(await extRes.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error consultando estadísticas.');
    } finally {
      setLoading(false);
    }
  }, [campusId, gradeId, shift, selectedCourseIds, studentId, testId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const toggleCourse = (cid: number) => {
    setSelectedCourseIds((prev) => {
      if (prev.includes(cid)) return prev.filter((id) => id !== cid);
      if (isCoord && prev.length >= 3) return prev;
      return [...prev, cid];
    });
  };

  const handleAddExternal = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback('');
    setError('');
    try {
      const res = await authFetch('/api/external-averages', {
        method: 'POST',
        body: JSON.stringify({
          label: extLabel.trim(),
          scopeType: extScope,
          gradeCode: extScope === 'GRADO' ? extGrade : null,
          courseCode: extScope === 'CURSO' ? extCourse : null,
          campusId: extScope === 'SEDE' || isCoord ? Number(extCampusId) || null : null,
          shift: extScope === 'JORNADA' ? extShift : null,
          studentUserId: extScope === 'ESTUDIANTE' ? Number(extStudentId) || null : null,
          area: extArea.trim() || 'GLOBAL',
          averageScore: Number(extScore),
          scaleMax: Number(extScaleMax) || 5,
          examDate: extDate,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo guardar el promedio externo.');
      setFeedback('Promedio externo registrado correctamente.');
      setExtLabel('');
      setExtScore('');
      void loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando registro.');
    }
  };

  const handleDeleteExternal = async (id: number) => {
    const res = await authFetch(`/api/external-averages/${id}`, { method: 'DELETE' });
    if (res.ok) void loadData();
  };

  const activeTaxonomyRows: WeaknessStat[] = analytics
    ? taxonomyTab === 'competency'
      ? analytics.byCompetency
      : taxonomyTab === 'dba'
        ? analytics.byDba
        : taxonomyTab === 'component'
          ? analytics.byComponent
          : taxonomyTab === 'level'
            ? analytics.byLevel
            : taxonomyTab === 'evidence'
              ? analytics.byEvidence
              : analytics.byArea
    : [];

  const studentsList = bootstrap.users.filter((u) => normalizeRole(u.role) === 'ESTUDIANTE' && u.active);

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-xs font-medium text-slate-500">
          {isRector
            ? 'Visión institucional completa · Comparación sin límite de cursos ni jornada'
            : isCoord
              ? 'Alcance de sede · Comparación máxima de 3 cursos simultáneamente'
              : role === 'DOCENTE'
                ? (user.assignedCourseId ? 'Alcance enfocado en tu curso dirigido y cursos asignados' : 'Alcance de tus cursos asignados')
                : 'Resultados personales de tus pruebas diagnósticas'}
        </p>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
          Informes, promedios externos y análisis estadístico
        </h1>
      </div>

      {/* Filters */}
      {!isStudent && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {isRector && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Sede</label>
                <select
                  value={campusId}
                  onChange={(e) => {
                    setCampusId(e.target.value);
                    setSelectedCourseIds([]);
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
                >
                  <option value="">Todas las sedes</option>
                  {bootstrap.campuses.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Jornada</label>
              <select
                value={shift}
                onChange={(e) => {
                  setShift(e.target.value);
                  setSelectedCourseIds([]);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
              >
                <option value="">Todas</option>
                <option value="Mañana">Mañana</option>
                <option value="Tarde">Tarde</option>
                <option value="Única">Única</option>
                <option value="Nocturna">Nocturna</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Grado</label>
              <select
                value={gradeId}
                disabled={role === 'DOCENTE' && Boolean(user.assignedGradeId)}
                onChange={(e) => {
                  setGradeId(e.target.value);
                  setSelectedCourseIds([]);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 disabled:bg-slate-100 focus:border-[#0A5EB0] focus:outline-none"
              >
                <option value="">Todos los grados</option>
                {bootstrap.grades.map((g) => (
                  <option key={g.id} value={g.id}>{g.name} ({g.code}°)</option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Estudiante</label>
              <select
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
              >
                <option value="">Todos</option>
                {studentsList.map((s) => (
                  <option key={s.id} value={s.id}>{s.fullName}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Prueba diagnóstica</label>
              <select
                value={testId}
                onChange={(e) => setTestId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
              >
                <option value="">Todas las pruebas</option>
                {tests.map((t) => (
                  <option key={t.id} value={t.id}>{t.title}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3">
            <div className="mb-2 flex items-center justify-between text-xs text-slate-600">
              <span className="font-medium">
                Comparar cursos específicos {isCoord ? `(${selectedCourseIds.length}/3 máx.)` : `(${selectedCourseIds.length || 'todos'})`}
              </span>
              {selectedCourseIds.length > 0 && (
                <button
                  onClick={() => setSelectedCourseIds([])}
                  className="text-[#0A5EB0] hover:underline"
                >
                  Limpiar selección
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {visibleCourses.map((c) => {
                const checked = selectedCourseIds.includes(c.id);
                const disabled = !checked && isCoord && selectedCourseIds.length >= 3;
                return (
                  <label
                    key={c.id}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${
                      checked
                        ? 'border-[#0A5EB0] bg-[#EDF5FC] text-[#0A5EB0]'
                        : disabled
                          ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleCourse(c.id)}
                      className="h-3.5 w-3.5 accent-[#0A5EB0]"
                    />
                    <span className="font-mono font-medium">{c.code}</span>
                    <span className="text-[11px] opacity-80">({c.shift})</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">{error}</div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">{feedback}</div>
      )}

      {loading || !analytics ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg border border-slate-200 bg-white" />
          ))}
        </div>
      ) : (
        <>
          {/* Descriptive statistics: central tendency & dispersion */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Media (x̄)</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#0A5EB0]">
                {analytics.stats.mean.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500">{analytics.stats.count} intentos</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Mediana</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {analytics.stats.median.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500">Percentil 50</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Moda</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                {analytics.stats.mode.length ? analytics.stats.mode.slice(0, 2).join(', ') : '—'}
              </div>
              <div className="text-[11px] text-slate-500">Más frecuente</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Desv. estándar (σ)</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {analytics.stats.stdDev.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500">Var: {analytics.stats.variance.toFixed(2)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Rango (Mín–Máx)</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                {analytics.stats.range.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500">
                {analytics.stats.min.toFixed(1)} a {analytics.stats.max.toFixed(1)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">IQR (Q3 − Q1)</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {analytics.stats.iqr.toFixed(2)}
              </div>
              <div className="text-[11px] text-slate-500">
                Q1 {analytics.stats.q1.toFixed(1)} · Q3 {analytics.stats.q3.toFixed(1)}
              </div>
            </div>
          </div>

          {/* Charts Row 1: Distribution & Course Comparison */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Distribución de desempeño (Decreto 1290)
              </h2>
              <p className="mb-4 text-xs text-slate-500">Cantidad de intentos por nivel de desempeño</p>
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={analytics.stats.distribution}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis dataKey="level" tick={{ fontSize: 12, fill: '#475569' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                    <Tooltip formatter={(val: unknown) => [`${val} intentos`, 'Frecuencia']} />
                    <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={52}>
                      {analytics.stats.distribution.map((d) => (
                        <Cell
                          key={d.level}
                          fill={
                            d.level === 'Bajo'
                              ? '#DC2626'
                              : d.level === 'Básico'
                                ? '#D97706'
                                : d.level === 'Alto'
                                  ? '#0A5EB0'
                                  : '#15803D'
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Comparativo por curso {shift ? `(Jornada ${shift})` : '(todas las jornadas)'}
              </h2>
              <p className="mb-4 text-xs text-slate-500">Promedio diagnóstico en escala 1.0 – 5.0</p>
              <div className="h-60">
                {analytics.byCourse.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">Sin datos para el filtro seleccionado.</div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.byCourse}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis dataKey="courseCode" tick={{ fontSize: 12, fill: '#475569' }} />
                      <YAxis domain={[0, 5]} tick={{ fontSize: 12, fill: '#475569' }} />
                      <Tooltip formatter={(val: unknown) => [Number(val).toFixed(2), 'Promedio']} />
                      <Bar dataKey="averageScore" fill="#0A5EB0" radius={[4, 4, 0, 0]} maxBarSize={48} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          {/* Charts Row 2: Temporal Evolution & External Comparisons */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Evolución temporal e historial de pruebas
              </h2>
              <p className="mb-4 text-xs text-slate-500">Variación (delta) respecto a la prueba anterior</p>
              <div className="h-56">
                {analytics.testHistory.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">Sin historial de pruebas.</div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={analytics.testHistory}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="title" tick={{ fontSize: 10, fill: '#475569' }} />
                      <YAxis domain={[0, 5]} tick={{ fontSize: 12, fill: '#475569' }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="averageScore" stroke="#1A2B6D" strokeWidth={2.5} name="Promedio" />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Comparativa contra promedios externos
              </h2>
              <p className="mb-4 text-xs text-slate-500">Promedio interno vs. externo normalizado a 5.0</p>
              <div className="h-56">
                {analytics.externalComparisons.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">Sin promedios externos registrados.</div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={analytics.externalComparisons}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis dataKey="scopeValue" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis domain={[0, 5]} tick={{ fontSize: 12, fill: '#475569' }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="internalScore5" name="Interno" fill="#0A5EB0" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="externalScore5" name="Externo" fill="#F5C400" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          {/* Complete Taxonomy Report (Competencia, DBA, Componente, Nivel, Evidencia, Área) */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Informe de debilidades y competencias a mejorar
                </h2>
                <p className="text-xs text-slate-500">Ordenado de mayor debilidad (menor acierto) a mayor fortaleza</p>
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['competency', 'Competencia'],
                    ['dba', 'DBA'],
                    ['component', 'Componente / eje'],
                    ['level', 'Nivel'],
                    ['evidence', 'Evidencia'],
                    ['area', 'Área'],
                  ] as Array<[TaxonomyTab, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setTaxonomyTab(key)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                      taxonomyTab === key
                        ? 'bg-[#EDF5FC] text-[#0A5EB0]'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Categoría</th>
                    <th className="px-4 py-3 text-right">Respuestas</th>
                    <th className="px-4 py-3 text-right">Aciertos</th>
                    <th className="px-4 py-3 text-right">% Acierto</th>
                    <th className="px-5 py-3 text-right">% Error / mejora</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeTaxonomyRows.map((row) => (
                    <tr key={row.name} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{row.name}</div>
                        {row.detail && <div className="text-xs text-slate-500">{row.detail}</div>}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{row.total}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{row.correct}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">{row.accuracyPct}%</td>
                      <td
                        className={`px-5 py-3 text-right font-mono font-semibold tabular-nums ${
                          row.weaknessPct >= 45
                            ? 'text-red-700'
                            : row.weaknessPct >= 25
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {row.weaknessPct}%
                      </td>
                    </tr>
                  ))}
                  {activeTaxonomyRows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-5 py-6 text-center text-xs text-slate-500">
                        No hay respuestas registradas para esta categoría.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Informe por sede y por jornada */}
          {!isStudent && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h3 className="font-display text-sm font-semibold text-slate-900">Informe por sede</h3>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-5 py-2.5">Sede</th>
                      <th className="px-4 py-2.5 text-right">Intentos</th>
                      <th className="px-5 py-2.5 text-right">Promedio</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analytics.byCampus.map((cp) => (
                      <tr key={cp.campusId}>
                        <td className="px-5 py-2.5 font-medium text-slate-900">{cp.campusName}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{cp.attempts}</td>
                        <td className="px-5 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0A5EB0]">{cp.averageScore.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h3 className="font-display text-sm font-semibold text-slate-900">Informe por jornada y grado</h3>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-5 py-2.5">Grupo</th>
                      <th className="px-4 py-2.5 text-right">Intentos</th>
                      <th className="px-5 py-2.5 text-right">Promedio</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analytics.byShift.map((sh) => (
                      <tr key={`sh-${sh.shift}`}>
                        <td className="px-5 py-2.5 font-medium text-slate-900">Jornada {sh.shift}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{sh.attempts}</td>
                        <td className="px-5 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0A5EB0]">{sh.averageScore.toFixed(2)}</td>
                      </tr>
                    ))}
                    {analytics.byGrade.map((g) => (
                      <tr key={`gr-${g.gradeCode}`}>
                        <td className="px-5 py-2.5 font-medium text-slate-900">Grado {g.gradeCode}°</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{g.attempts}</td>
                        <td className="px-5 py-2.5 text-right font-mono font-semibold tabular-nums text-[#1A2B6D]">{g.averageScore.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Student Report Table */}
          {!isStudent && analytics.byStudent.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h3 className="font-display text-sm font-semibold text-slate-900">Informe por estudiante</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-5 py-2.5">Estudiante</th>
                      <th className="px-4 py-2.5">Documento</th>
                      <th className="px-4 py-2.5">Curso</th>
                      <th className="px-4 py-2.5">Jornada</th>
                      <th className="px-4 py-2.5">Sede</th>
                      <th className="px-4 py-2.5 text-right">Intentos</th>
                      <th className="px-5 py-2.5 text-right">Promedio</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analytics.byStudent.map((s) => (
                      <tr key={s.studentUserId} className="hover:bg-slate-50">
                        <td className="px-5 py-2.5 font-medium text-slate-900">{s.fullName}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{s.documentNumber}</td>
                        <td className="px-4 py-2.5 font-mono">{s.courseCode}</td>
                        <td className="px-4 py-2.5">{s.shift}</td>
                        <td className="px-4 py-2.5">{s.campusName}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.attempts}</td>
                        <td className={`px-5 py-2.5 text-right font-mono font-semibold tabular-nums ${s.averageScore < 3 ? 'text-red-700' : 'text-emerald-700'}`}>
                          {s.averageScore.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* External Averages Upload & Management (Rector & Coordinador) */}
          {(isRector || isCoord) && (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-5">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Cargar y gestionar promedios externos
                </h2>
                <p className="text-xs text-slate-500">
                  Registra resultados de otras pruebas (simulacros Saber, externas) para contrastarlos con los promedios internos.
                </p>
              </div>

              <form onSubmit={handleAddExternal} className="grid grid-cols-1 gap-3 border-b border-slate-100 pb-5 sm:grid-cols-2 lg:grid-cols-4">
                <input
                  required
                  value={extLabel}
                  onChange={(e) => setExtLabel(e.target.value)}
                  placeholder="Nombre de la prueba externa"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none lg:col-span-2"
                />
                <select
                  value={extScope}
                  onChange={(e) => setExtScope(e.target.value as typeof extScope)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none"
                >
                  <option value="GRADO">Por grado</option>
                  <option value="CURSO">Por curso</option>
                  <option value="SEDE">Por sede</option>
                  <option value="JORNADA">Por jornada</option>
                  <option value="ESTUDIANTE">Por estudiante</option>
                </select>

                {extScope === 'GRADO' && (
                  <select value={extGrade} onChange={(e) => setExtGrade(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                    {bootstrap.grades.map((g) => <option key={g.id} value={g.code}>Grado {g.code}°</option>)}
                  </select>
                )}
                {extScope === 'CURSO' && (
                  <select value={extCourse} onChange={(e) => setExtCourse(e.target.value)} required className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                    <option value="">Selecciona curso</option>
                    {bootstrap.courses.map((c) => <option key={c.id} value={c.code}>{c.code} ({c.shift})</option>)}
                  </select>
                )}
                {extScope === 'SEDE' && (
                  <select value={extCampusId} onChange={(e) => setExtCampusId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                    {bootstrap.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
                {extScope === 'JORNADA' && (
                  <select value={extShift} onChange={(e) => setExtShift(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                    <option value="Mañana">Mañana</option>
                    <option value="Tarde">Tarde</option>
                    <option value="Única">Única</option>
                  </select>
                )}
                {extScope === 'ESTUDIANTE' && (
                  <select value={extStudentId} onChange={(e) => setExtStudentId(e.target.value)} required className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                    <option value="">Selecciona estudiante</option>
                    {studentsList.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                  </select>
                )}

                <input
                  value={extArea}
                  onChange={(e) => setExtArea(e.target.value)}
                  placeholder="Área (ej. GLOBAL, Matemáticas)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none"
                />
                <input
                  required
                  type="number"
                  step="0.01"
                  value={extScore}
                  onChange={(e) => setExtScore(e.target.value)}
                  placeholder="Promedio obtenido"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none"
                />
                <input
                  required
                  type="number"
                  step="1"
                  value={extScaleMax}
                  onChange={(e) => setExtScaleMax(e.target.value)}
                  placeholder="Escala máx. (ej. 5 o 100)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none"
                />
                <input
                  required
                  type="date"
                  value={extDate}
                  onChange={(e) => setExtDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] sm:col-span-2 lg:col-span-4 lg:w-fit"
                >
                  <Plus className="h-3.5 w-3.5" /> Registrar promedio externo
                </button>
              </form>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5">Prueba externa</th>
                      <th className="px-3 py-2.5">Alcance</th>
                      <th className="px-3 py-2.5">Área</th>
                      <th className="px-3 py-2.5">Fecha</th>
                      <th className="px-3 py-2.5 text-right">Original</th>
                      <th className="px-3 py-2.5 text-right">Escala 5.0</th>
                      <th className="px-4 py-2.5 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {externalRows.map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">{row.label}</td>
                        <td className="px-3 py-2.5 text-slate-600">
                          {row.scopeType} {row.courseCode || row.gradeCode || row.shift || ''}
                        </td>
                        <td className="px-3 py-2.5">{row.area}</td>
                        <td className="px-3 py-2.5 font-mono text-slate-500">{row.examDate}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{row.averageScore}/{row.scaleMax}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-[#0A5EB0]">{row.normalizedScore5.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            onClick={() => handleDeleteExternal(row.id)}
                            className="inline-flex items-center gap-1 text-red-700 hover:underline"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Quitar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
