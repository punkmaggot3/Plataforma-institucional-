import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, UserCheck, X } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { AcademicBootstrap, AppUser, AuditLogRow } from '../types.ts';

interface StudentOverview {
  enrollments: Array<{ courseId: number; courseCode: string; courseName: string }>;
  gradeCards: Array<{
    assignmentId: number;
    periodId: number;
    periodName: string;
    subjectName: string;
    courseCode: string;
    teacherName: string;
    autoEvalEnabled: boolean;
    procedural: number | null;
    hetero: number;
    coeval: number | null;
    autoAdjusted: number | null;
    autoSubmitted: boolean;
    attitudinal: number | null;
    finalGrade: number | null;
    performanceLevel: string;
  }>;
  heteroEvents: Array<{
    id: number;
    eventDate: string;
    classTopic: string;
    discountApplied: number;
    justification: string;
    causeName: string | null;
    periodId: number;
  }>;
  auditLogs: AuditLogRow[];
  diagnosticAttempts: Array<{
    id: number;
    subjectName: string;
    totalQuestions: number;
    correctCount: number;
    scoreScaled: number;
    submittedAt: string;
  }>;
}

interface AutoEvalView {
  enabled: boolean;
  alreadySubmitted: boolean;
  submission: { rawAverage: number; heteroAtSubmission: number; adjustedScore: number; submittedAt: string } | null;
  rubrics: Array<{ id: number; criterion: string; description: string; weightPercent: number }>;
  heteroEvents: Array<{ id: number; eventDate: string; causeName: string | null; justification: string; discountApplied: number }>;
  currentHetero: number;
}

interface StudentDirectoryItem {
  id: number;
  fullName: string;
  documentNumber: string;
  email: string;
  campusId: number | null;
  campusName: string;
  shift: string;
  courseId: number | null;
  courseCode: string;
  courseName: string;
  gradeId: number | null;
  gradeCode: string;
  gradeName: string;
  searchKey: string;
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const RESULTS_PAGE_SIZE = 12;

export function StudentPortalView({
  bootstrap,
  user,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
}) {
  const role = normalizeRole(user.role);
  const isStaff = role !== 'ESTUDIANTE';

  const [data, setData] = useState<StudentOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [selectedStudentId, setSelectedStudentId] = useState<number>(isStaff ? 0 : user.id);

  // Scalable filter & search state for staff
  const [filterGradeId, setFilterGradeId] = useState<string>(
    role === 'DOCENTE' && user.assignedGradeId && !user.assignedCourseId ? String(user.assignedGradeId) : ''
  );
  const [filterCourseId, setFilterCourseId] = useState<string>(
    role === 'DOCENTE' && user.assignedCourseId ? String(user.assignedCourseId) : ''
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [resultsOpen, setResultsOpen] = useState<boolean>(false);
  const [visibleLimit, setVisibleLimit] = useState<number>(RESULTS_PAGE_SIZE);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const [activeAutoTarget, setActiveAutoTarget] = useState<{ assignmentId: number; periodId: number; subjectName: string } | null>(null);
  const [autoView, setAutoView] = useState<AutoEvalView | null>(null);
  const [autoScores, setAutoScores] = useState<Record<number, number>>({});
  const [reflection, setReflection] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // Enrich active students with active enrollment, course, grade, and campus (scoped by role)
  const studentDirectory = useMemo<StudentDirectoryItem[]>(() => {
    if (!isStaff) return [];
    const courseById = new Map(bootstrap.courses.map((c) => [c.id, c]));
    const gradeById = new Map(bootstrap.grades.map((g) => [g.id, g]));
    const campusById = new Map(bootstrap.campuses.map((cp) => [cp.id, cp]));
    const enrollmentByStudent = new Map<number, typeof bootstrap.enrollments[number]>();
    for (const enr of bootstrap.enrollments) {
      if (enr.active && enr.status === 'ACTIVA') {
        enrollmentByStudent.set(enr.studentUserId, enr);
      }
    }

    return bootstrap.users
      .filter((u) => normalizeRole(u.role) === 'ESTUDIANTE' && u.active)
      .map((u) => {
        const enr = enrollmentByStudent.get(u.id);
        const course = enr ? courseById.get(enr.courseId) : undefined;
        const grade = course ? gradeById.get(course.gradeId) : undefined;
        const campusId = course?.campusId ?? u.campusId ?? null;
        const campus = campusId ? campusById.get(campusId) : undefined;
        const doc = u.documentNumber || '';
        const shift = course?.shift || u.shift || '';
        return {
          id: u.id,
          fullName: u.fullName,
          documentNumber: doc,
          email: u.email,
          campusId,
          campusName: campus?.name ?? 'Sin sede',
          shift,
          courseId: course?.id ?? null,
          courseCode: course?.code ?? 'Sin curso',
          courseName: course?.name ?? '',
          gradeId: grade?.id ?? null,
          gradeCode: grade?.code ?? '—',
          gradeName: grade?.name ?? 'Sin grado',
          searchKey: normalizeText(`${u.fullName} ${doc} ${course?.code ?? ''} ${grade?.code ?? ''} ${u.email}`),
        };
      })
      .filter((item) => {
        if (role === 'COORDINADOR' && user.campusId && item.campusId !== user.campusId) return false;
        if (role === 'DOCENTE' && user.assignedGradeId && item.gradeId && item.gradeId !== user.assignedGradeId) return false;
        return true;
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'es'));
  }, [bootstrap, isStaff, role, user.campusId, user.assignedGradeId]);

  const availableGrades = useMemo(() => {
    const active = bootstrap.grades.filter((g) => g.active);
    if (role === 'DOCENTE' && user.assignedGradeId) {
      return active.filter((g) => g.id === user.assignedGradeId);
    }
    return active.sort((a, b) => a.levelOrder - b.levelOrder);
  }, [bootstrap.grades, role, user.assignedGradeId]);

  const availableCourses = useMemo(() => {
    return bootstrap.courses
      .filter((c) => {
        if (!c.active) return false;
        if (role === 'COORDINADOR' && user.campusId && c.campusId !== user.campusId) return false;
        if (role === 'DOCENTE' && user.assignedGradeId && c.gradeId !== user.assignedGradeId) return false;
        if (filterGradeId && String(c.gradeId) !== filterGradeId) return false;
        return true;
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'es', { numeric: true }));
  }, [bootstrap.courses, role, user.campusId, user.assignedGradeId, filterGradeId]);

  const filteredStudents = useMemo(() => {
    const tokens = normalizeText(searchQuery).split(/\s+/).filter(Boolean);
    return studentDirectory.filter((st) => {
      if (filterGradeId && String(st.gradeId ?? '') !== filterGradeId) return false;
      if (filterCourseId && String(st.courseId ?? '') !== filterCourseId) return false;
      if (tokens.length > 0 && !tokens.every((t) => st.searchKey.includes(t))) return false;
      return true;
    });
  }, [studentDirectory, filterGradeId, filterCourseId, searchQuery]);

  const selectedStudent = useMemo(
    () => studentDirectory.find((s) => s.id === selectedStudentId) ?? null,
    [studentDirectory, selectedStudentId]
  );

  const selectedFilteredPos = useMemo(
    () => filteredStudents.findIndex((s) => s.id === selectedStudentId),
    [filteredStudents, selectedStudentId]
  );

  // Close search popover on outside click
  useEffect(() => {
    const onClickOutside = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setResultsOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  // Ensure initial student is picked safely inside the staff's visible list
  useEffect(() => {
    if (!isStaff) {
      setSelectedStudentId(user.id);
      return;
    }
    if (selectedStudentId === 0 && studentDirectory.length > 0) {
      setSelectedStudentId(studentDirectory[0].id);
    }
  }, [isStaff, selectedStudentId, studentDirectory, user.id]);

  // Reset pagination & active keyboard index whenever filters change
  useEffect(() => {
    setVisibleLimit(RESULTS_PAGE_SIZE);
    setActiveIndex(0);
  }, [filterGradeId, filterCourseId, searchQuery]);

  const loadOverview = useCallback(async () => {
    const targetId = isStaff ? selectedStudentId : user.id;
    if (!targetId) {
      setData(null);
      return;
    }
    setErr('');
    setLoadingOverview(true);
    try {
      const res = await authFetch(`/api/student/overview?studentId=${targetId}`);
      const json = await res.json();
      if (!res.ok) {
        setErr(json.error || 'No se pudo cargar la información del estudiante.');
        setData(null);
        return;
      }
      setData(json);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error consultando el portal estudiantil.');
      setData(null);
    } finally {
      setLoadingOverview(false);
    }
  }, [isStaff, selectedStudentId, user.id]);

  useEffect(() => {
    setActiveAutoTarget(null);
    setAutoView(null);
    void loadOverview();
  }, [loadOverview]);

  const selectStudent = (id: number) => {
    setSelectedStudentId(id);
    setResultsOpen(false);
  };

  const stepStudent = (delta: -1 | 1) => {
    if (filteredStudents.length === 0) return;
    const baseIdx = selectedFilteredPos >= 0 ? selectedFilteredPos : 0;
    const nextIdx = (baseIdx + delta + filteredStudents.length) % filteredStudents.length;
    setSelectedStudentId(filteredStudents[nextIdx].id);
  };

  const clearFilters = () => {
    setFilterGradeId(role === 'DOCENTE' && user.assignedGradeId ? String(user.assignedGradeId) : '');
    setFilterCourseId('');
    setSearchQuery('');
    setVisibleLimit(RESULTS_PAGE_SIZE);
  };

  const openAutoEval = async (assignmentId: number, periodId: number, subjectName: string) => {
    setMsg('');
    setErr('');
    const res = await authFetch(`/api/autoeval/student-view?assignmentId=${assignmentId}&periodId=${periodId}`);
    if (!res.ok) {
      setErr('No fue posible abrir la autoevaluación.');
      return;
    }
    const view: AutoEvalView = await res.json();
    setAutoView(view);
    setActiveAutoTarget({ assignmentId, periodId, subjectName });
    const defaults: Record<number, number> = {};
    for (const r of view.rubrics) defaults[r.id] = 4.0;
    setAutoScores(defaults);
  };

  const handleSubmitAuto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAutoTarget || !autoView) return;
    setErr('');
    setMsg('');
    const res = await authFetch('/api/autoeval/submit', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId: activeAutoTarget.assignmentId,
        periodId: activeAutoTarget.periodId,
        studentReflection: reflection,
        responses: autoView.rubrics.map((r) => ({ rubricId: r.id, score: autoScores[r.id] ?? 3.0 })),
      }),
    });
    if (!res.ok) {
      setErr((await res.json()).error || 'No se pudo enviar la autoevaluación.');
      return;
    }
    setMsg('Autoevaluación enviada (registro único del periodo completado).');
    setActiveAutoTarget(null);
    setAutoView(null);
    await loadOverview();
  };

  const displayedResults = filteredStudents.slice(0, visibleLimit);
  const hasFiltersActive = Boolean(
    searchQuery.trim() ||
      filterCourseId ||
      (filterGradeId && !(role === 'DOCENTE' && user.assignedGradeId))
  );

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-xs text-slate-500">
          Consulta de solo lectura · Llamados con fecha y autoevaluación única por periodo
        </p>
        <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">
          {isStaff ? 'Vista previa portal estudiantil' : 'Mi historial académico'}
        </h1>
      </div>

      {/* Scalable Student Lookup Panel (Staff only) */}
      {isStaff && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
            {/* Grade filter */}
            <div className="md:col-span-3">
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Grado</label>
              <select
                value={filterGradeId}
                disabled={role === 'DOCENTE' && Boolean(user.assignedGradeId)}
                onChange={(e) => {
                  setFilterGradeId(e.target.value);
                  setFilterCourseId('');
                  setResultsOpen(true);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs disabled:bg-slate-100"
              >
                <option value="">Todos los grados</option>
                {availableGrades.map((g) => (
                  <option key={g.id} value={g.id}>
                    Grado {g.code}° ({g.name})
                  </option>
                ))}
              </select>
            </div>

            {/* Cascading course filter */}
            <div className="md:col-span-3">
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Curso</label>
              <select
                value={filterCourseId}
                onChange={(e) => {
                  setFilterCourseId(e.target.value);
                  setResultsOpen(true);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">Todos los cursos</option>
                {availableCourses.map((c) => (
                  <option key={c.id} value={c.id}>
                    Curso {c.code} · {c.shift}
                  </option>
                ))}
              </select>
            </div>

            {/* Search by name or document with live popover */}
            <div ref={pickerRef} className="relative md:col-span-6">
              <label className="mb-1 block text-[11px] font-medium text-slate-600">
                Buscar por nombre o documento
              </label>
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-3 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onFocus={() => setResultsOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setResultsOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setResultsOpen(true);
                      setActiveIndex((prev) => Math.min(prev + 1, Math.max(0, displayedResults.length - 1)));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setActiveIndex((prev) => Math.max(0, prev - 1));
                    } else if (e.key === 'Enter' && displayedResults[activeIndex]) {
                      e.preventDefault();
                      selectStudent(displayedResults[activeIndex].id);
                    } else if (e.key === 'Escape') {
                      setResultsOpen(false);
                    }
                  }}
                  placeholder="Escribe nombre, apellido o número de documento..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-8 text-xs focus:border-[#0A5EB0] focus:outline-none focus:ring-2 focus:ring-[#0A5EB0]/20"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setResultsOpen(true);
                    }}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-2.5 text-slate-400 hover:text-slate-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {resultsOpen && (
                <div className="absolute z-30 mt-1.5 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
                    <span>
                      {filteredStudents.length}{' '}
                      {filteredStudents.length === 1 ? 'estudiante encontrado' : 'estudiantes encontrados'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setResultsOpen(false)}
                      className="text-slate-500 hover:text-slate-800"
                    >
                      Cerrar
                    </button>
                  </div>

                  {displayedResults.length === 0 ? (
                    <div className="px-4 py-5 text-center text-xs text-slate-500">
                      No se encontraron estudiantes con esos criterios.
                    </div>
                  ) : (
                    <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                      {displayedResults.map((st, idx) => {
                        const isSelected = st.id === selectedStudentId;
                        const isHighlighted = idx === activeIndex;
                        return (
                          <button
                            key={st.id}
                            type="button"
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => selectStudent(st.id)}
                            className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors ${
                              isSelected
                                ? 'bg-[#EDF5FC] text-[#0A5EB0]'
                                : isHighlighted
                                  ? 'bg-slate-50 text-slate-900'
                                  : 'text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate font-semibold">{st.fullName}</div>
                              <div className="font-mono text-[11px] text-slate-500">
                                Doc. {st.documentNumber || '—'} · {st.campusName}
                              </div>
                            </div>
                            <div className="shrink-0 text-right">
                              <div className="font-mono text-[11px] font-semibold text-slate-800">
                                {st.courseCode}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {st.gradeCode !== '—' ? `Grado ${st.gradeCode}°` : 'Sin grado'}
                                {st.shift ? ` · ${st.shift}` : ''}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {filteredStudents.length > displayedResults.length && (
                    <div className="border-t border-slate-100 bg-slate-50 px-3 py-2 text-center">
                      <button
                        type="button"
                        onClick={() => setVisibleLimit((prev) => prev + RESULTS_PAGE_SIZE)}
                        className="text-xs font-medium text-[#0A5EB0] hover:underline"
                      >
                        Mostrar más ({filteredStudents.length - displayedResults.length} restantes)
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Active selected student summary + quick prev/next stepping */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            {selectedStudent ? (
              <div className="flex items-center gap-2.5 text-xs">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EDF5FC] text-[#0A5EB0]">
                  <UserCheck className="h-4 w-4" />
                </span>
                <div>
                  <div className="font-semibold text-slate-900">
                    {selectedStudent.fullName}{' '}
                    <span className="font-mono font-normal text-slate-500">
                      (Doc. {selectedStudent.documentNumber || '—'})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {selectedStudent.gradeCode !== '—' ? `Grado ${selectedStudent.gradeCode}°` : 'Sin grado'} · Curso{' '}
                    <span className="font-mono font-medium text-slate-700">{selectedStudent.courseCode}</span>
                    {selectedStudent.shift ? ` · Jornada ${selectedStudent.shift}` : ''} · {selectedStudent.campusName}
                  </div>
                </div>
              </div>
            ) : (
              <span className="text-xs text-slate-500">
                {studentDirectory.length === 0
                  ? 'No hay estudiantes activos registrados en tu alcance.'
                  : 'Usa los filtros o el buscador para consultar un estudiante.'}
              </span>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-500">
                {filteredStudents.length}{' '}
                {filteredStudents.length === 1 ? 'resultado' : 'resultados'}
                {selectedFilteredPos >= 0 && filteredStudents.length > 0
                  ? ` (${selectedFilteredPos + 1}/${filteredStudents.length})`
                  : ''}
              </span>
              {hasFiltersActive && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                >
                  Limpiar filtros
                </button>
              )}
              {filteredStudents.length > 1 && (
                <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-300 bg-white">
                  <button
                    type="button"
                    onClick={() => stepStudent(-1)}
                    title="Estudiante anterior"
                    className="inline-flex items-center gap-1 border-r border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Ant.
                  </button>
                  <button
                    type="button"
                    onClick={() => stepStudent(1)}
                    title="Siguiente estudiante"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Sig. <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {err && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">{err}</div>}
      {msg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">{msg}</div>}

      {loadingOverview ? (
        <div className="h-64 animate-pulse rounded-lg border border-slate-200 bg-white" />
      ) : !data ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          {isStaff
            ? 'Selecciona un estudiante desde el buscador o los filtros de grado y curso para ver su historial.'
            : 'No se encontró información académica disponible.'}
        </div>
      ) : (
        <>

      {/* Autoevaluación Modal/Card */}
      {activeAutoTarget && autoView && (
        <form onSubmit={handleSubmitAuto} className="space-y-4 rounded-xl border border-[#C6DCF2] bg-white p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Autoevaluación — {activeAutoTarget.subjectName}
              </h2>
              <p className="text-xs text-slate-600">
                Solo puedes presentarla una vez por periodo. Tu nota se ajusta considerando tu heteroevaluación actual:{' '}
                <span className="font-mono font-semibold">{autoView.currentHetero.toFixed(1)}</span>.
              </p>
            </div>
            <button type="button" onClick={() => setActiveAutoTarget(null)} className="text-xs text-slate-500 hover:underline">
              Cerrar
            </button>
          </div>

          {autoView.heteroEvents.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <div className="font-semibold">Llamados de atención registrados antes de tu autoevaluación:</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {autoView.heteroEvents.map((ev) => (
                  <li key={ev.id}>
                    <span className="font-mono">{ev.eventDate}</span> — {ev.causeName ?? 'Ajuste'} (-{ev.discountApplied}): {ev.justification}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {autoView.alreadySubmitted && autoView.submission ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              Ya completaste tu autoevaluación este periodo. Valor bruto:{' '}
              <span className="font-mono font-semibold">{autoView.submission.rawAverage.toFixed(1)}</span> · Ajustado:{' '}
              <span className="font-mono font-semibold">{autoView.submission.adjustedScore.toFixed(1)}</span>.
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {autoView.rubrics.map((r) => (
                  <div key={r.id} className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 p-3 sm:flex-row sm:items-center">
                    <div>
                      <div className="text-sm font-medium text-slate-900">{r.criterion}</div>
                      <div className="text-xs text-slate-500">{r.description}</div>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min="1"
                        max="5"
                        step="0.1"
                        value={autoScores[r.id] ?? 4}
                        onChange={(e) => setAutoScores({ ...autoScores, [r.id]: Number(e.target.value) })}
                        className="accent-[#0A5EB0]"
                      />
                      <span className="w-10 text-right font-mono text-sm font-semibold tabular-nums">
                        {(autoScores[r.id] ?? 4).toFixed(1)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <textarea
                rows={2}
                value={reflection}
                onChange={(e) => setReflection(e.target.value)}
                placeholder="Reflexión breve sobre tu desempeño en este periodo"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button type="submit" disabled={isStaff} className="rounded-lg bg-[#0A5EB0] px-5 py-2 text-sm font-medium text-white hover:bg-[#084C8F] disabled:opacity-50">
                Enviar autoevaluación definitiva
              </button>
            </>
          )}
        </form>
      )}

      {/* Grades Table */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Mis notas por materia y periodo
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
              <tr>
                <th className="px-5 py-3">Materia</th>
                <th className="px-4 py-3">Periodo</th>
                <th className="px-4 py-3 text-right">Procedimental</th>
                <th className="px-4 py-3 text-right">Hetero</th>
                <th className="px-4 py-3 text-right">Coeval</th>
                <th className="px-4 py-3 text-right">Auto adj.</th>
                <th className="px-4 py-3 text-right">Definitiva</th>
                <th className="px-5 py-3 text-right">Autoevaluación</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.gradeCards.map((gc) => (
                <tr key={`${gc.assignmentId}-${gc.periodId}`}>
                  <td className="px-5 py-3 font-medium text-slate-900">{gc.subjectName}</td>
                  <td className="px-4 py-3 text-slate-600">{gc.periodName}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{gc.procedural?.toFixed(1) ?? '—'}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{gc.hetero.toFixed(1)}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{gc.coeval?.toFixed(1) ?? '—'}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{gc.autoAdjusted?.toFixed(1) ?? '—'}</td>
                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#0A5EB0]">
                    {gc.finalGrade?.toFixed(1) ?? '—'}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {gc.autoSubmitted ? (
                      <span className="text-xs text-emerald-700">Enviada</span>
                    ) : gc.autoEvalEnabled ? (
                      <button
                        onClick={() => openAutoEval(gc.assignmentId, gc.periodId, gc.subjectName)}
                        className="text-xs font-medium text-[#0A5EB0] hover:underline"
                      >
                        Presentar
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">No habilitada</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Disciplinary Events with exact dates */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Llamados de atención con fecha ({data.heteroEvents.length})
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {data.heteroEvents.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">Sin llamados de atención registrados.</div>
            ) : (
              data.heteroEvents.map((ev) => (
                <div key={ev.id} className="flex items-start justify-between gap-4 px-5 py-3 text-sm">
                  <div>
                    <div className="font-medium text-slate-900">{ev.causeName ?? 'Ajuste manual'}</div>
                    <div className="text-xs text-slate-600">{ev.justification}</div>
                    <div className="font-mono text-[11px] text-slate-500">{ev.eventDate} · {ev.classTopic}</div>
                  </div>
                  <span className="font-mono font-semibold tabular-nums text-red-700">
                    -{ev.discountApplied.toFixed(2)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Mi bitácora inmutable
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {data.auditLogs.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">Sin movimientos registrados.</div>
            ) : (
              data.auditLogs.slice(0, 12).map((l) => (
                <div key={l.id} className="px-5 py-3 text-xs">
                  <div className="font-medium text-slate-900">{l.action.replaceAll('_', ' ')} — {l.newValue}</div>
                  <div className="text-slate-500">{l.reason || l.previousValue} · {new Date(l.createdAt).toLocaleString('es-CO')}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
