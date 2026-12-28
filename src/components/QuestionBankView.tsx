import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Clock,
  CloudOff,
  Edit3,
  Eye,
  Image as ImageIcon,
  Layers,
  Play,
  Plus,
  Shuffle,
  Target,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { compressImageFileToDataUrl } from '../lib/media.ts';
import { normalizeRole } from '../shared/grading.ts';
import { ICFES_FUNDAMENTAL_AREAS, type IcfesAreaScore, type IcfesLevelInfo, type ImprovementPlanItem } from '../shared/icfes.ts';
import type { AcademicBootstrap, AppUser, DiagnosticTestRow, QuestionContextImage, QuestionContextRow } from '../types.ts';

interface QuestionRow {
  id: number;
  gradeCode: string;
  area: string;
  dbaText: string;
  competency: string;
  component: string;
  level: string;
  evidence: string;
  context: string;
  prompt: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctOption?: 'A' | 'B' | 'C' | 'D';
  imageDataUrl?: string;
  contextGroupId?: number | null;
  contextGroupTitle?: string | null;
}

interface TakeQuestion {
  id: number;
  area: string;
  competency: string;
  component: string;
  level: string;
  context: string;
  imageDataUrl?: string;
  contextGroupId?: number | null;
  prompt: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
}

interface ContextGroupSummary {
  id: number;
  title: string;
  area: string;
  bodyText: string;
  images: QuestionContextImage[];
}

interface DistributionPreview {
  gradeCode: string;
  totalAvailable: number;
  availableCounts: Record<string, number>;
  missingFundamentalAreas: string[];
  requestedTotal: number;
  adjustedTotal: number;
  distribution: Record<string, number>;
  isExactEqual: boolean;
}

interface AttemptReport {
  attempt: {
    id: number;
    testId: number | null;
    testTitle: string;
    studentName: string;
    documentNumber: string;
    courseCode: string;
    status: string;
    totalQuestions: number;
    correctCount: number;
    scoreScaled: number;
    icfesGlobalScore: number;
    startedAt: string;
    submittedAt: string;
  };
  icfes: {
    globalScore: number;
    globalLevel: IcfesLevelInfo;
    scoreScaled5: number;
    correctCount: number;
    totalQuestions: number;
    accuracyPct: number;
    areaScores: IcfesAreaScore[];
  };
  details: Array<{
    questionId: number;
    area: string;
    dbaText: string;
    competency: string;
    component: string;
    level: string;
    evidence: string;
    context: string;
    prompt: string;
    imageDataUrl?: string;
    contextGroupId?: number | null;
    optionA: string;
    optionB: string;
    optionC: string;
    optionD: string;
    selectedOption: string;
    correctOption: string;
    isCorrect: boolean;
    explanation: string;
  }>;
  contextGroups?: Record<number, ContextGroupSummary>;
  improvementPlan: ImprovementPlanItem[];
}

interface TeacherReport {
  test: {
    id: number;
    title: string;
    gradeCode: string;
    totalQuestions: number;
    durationMinutes: number;
    areaDistribution: Record<string, number>;
  };
  summary: {
    totalEvaluated: number;
    inProgressCount: number;
    expiredCount: number;
    avgGlobalIcfes: number;
    avgGlobalLevel: IcfesLevelInfo;
    avgScaled5: number;
    levelDistribution: {
      Bajo: number;
      Básico: number;
      Alto: number;
      Superior: number;
    };
  };
  areaBreakdown: Array<{
    area: string;
    correct: number;
    total: number;
    avgScore100: number;
    levelCode: string;
    levelLabel: string;
    levelColor: 'red' | 'amber' | 'blue' | 'emerald';
  }>;
  questionStats: Array<{
    questionId: number;
    area: string;
    competency: string;
    component: string;
    dbaText: string;
    prompt: string;
    correctOption: string;
    totalResponses: number;
    correctCount: number;
    accuracyPct: number;
    counts: { A: number; B: number; C: number; D: number; N: number };
  }>;
  improvementPlan: ImprovementPlanItem[];
  students: Array<{
    attemptId: number;
    studentName: string;
    documentNumber: string;
    courseCode: string;
    status: string;
    correctCount: number;
    totalQuestions: number;
    scoreScaled: number | null;
    icfesGlobalScore: number | null;
    weakAreas: string[];
    submittedAt: string;
  }>;
}

const EMPTY_FORM = {
  gradeCode: '7',
  area: 'Matemáticas',
  dbaText: '',
  competency: '',
  component: '',
  level: 'Medio',
  evidence: '',
  context: '',
  prompt: '',
  optionA: '',
  optionB: '',
  optionC: '',
  optionD: '',
  correctOption: 'A' as 'A' | 'B' | 'C' | 'D',
  imageDataUrl: '',
};

interface BundleQuestionDraft {
  id: string;
  dbaText: string;
  competency: string;
  component: string;
  level: string;
  evidence: string;
  imageDataUrl: string;
  prompt: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctOption: 'A' | 'B' | 'C' | 'D';
  explanation: string;
}

function makeBundleQuestionDraft(): BundleQuestionDraft {
  return {
    id: `bq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dbaText: '',
    competency: '',
    component: '',
    level: 'Medio',
    evidence: '',
    imageDataUrl: '',
    prompt: '',
    optionA: '',
    optionB: '',
    optionC: '',
    optionD: '',
    correctOption: 'A',
    explanation: '',
  };
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function levelClasses(color: 'red' | 'amber' | 'blue' | 'emerald'): string {
  if (color === 'emerald') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (color === 'blue') return 'bg-sky-50 text-[#0A5EB0] border-sky-200';
  if (color === 'amber') return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-red-50 text-red-800 border-red-200';
}

function levelBarColor(color: 'red' | 'amber' | 'blue' | 'emerald'): string {
  if (color === 'emerald') return 'bg-emerald-600';
  if (color === 'blue') return 'bg-[#0A5EB0]';
  if (color === 'amber') return 'bg-amber-500';
  return 'bg-red-600';
}

function priorityClasses(p: 'ALTA' | 'MEDIA' | 'REFUERZO'): string {
  if (p === 'ALTA') return 'border-red-200 bg-red-50 text-red-800';
  if (p === 'MEDIA') return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-sky-200 bg-sky-50 text-[#0A5EB0]';
}

function draftKey(attemptId: number): string {
  return `diag_draft_${attemptId}`;
}

export function QuestionBankView({
  bootstrap,
  user,
  selectedPeriodId,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  selectedPeriodId: number;
}) {
  const role = normalizeRole(user.role);
  const isStudent = role === 'ESTUDIANTE';
  const canManage = role === 'RECTOR' || role === 'COORDINADOR' || role === 'DOCENTE';

  const [tab, setTab] = useState<'tests' | 'bank' | 'contexts'>('tests');
  const [questions, setQuestions] = useState<QuestionRow[]>([]);
  const [contexts, setContexts] = useState<QuestionContextRow[]>([]);
  const [tests, setTests] = useState<DiagnosticTestRow[]>([]);
  const [filterGrade, setFilterGrade] = useState('');
  const [filterArea, setFilterArea] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  // Question CRUD modal
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showQModal, setShowQModal] = useState(false);
  const [qForm, setQForm] = useState(EMPTY_FORM);

  // ICFES 1+3 Bundle creator state
  const [ctxTitle, setCtxTitle] = useState('');
  const [ctxGradeCode, setCtxGradeCode] = useState('7');
  const [ctxArea, setCtxArea] = useState('Lectura Crítica');
  const [ctxBodyText, setCtxBodyText] = useState('');
  const [ctxImages, setCtxImages] = useState<QuestionContextImage[]>([]);
  const [ctxQuestions, setCtxQuestions] = useState<BundleQuestionDraft[]>([
    makeBundleQuestionDraft(),
    makeBundleQuestionDraft(),
    makeBundleQuestionDraft(),
  ]);
  const [savingBundle, setSavingBundle] = useState(false);
  const [deleteCtxConfirm, setDeleteCtxConfirm] = useState<number | null>(null);

  // Create ICFES Diagnostic Test form
  const [testTitle, setTestTitle] = useState('');
  const [testGradeId, setTestGradeId] = useState<number>(
    role === 'DOCENTE' && user.assignedGradeId
      ? user.assignedGradeId
      : (bootstrap.grades.find((g) => g.code === '7')?.id ?? bootstrap.grades[0]?.id ?? 0)
  );
  const [testTotalQ, setTestTotalQ] = useState<number>(15);
  const [testDurationMin, setTestDurationMin] = useState<number>(60);
  const [adjustEqual, setAdjustEqual] = useState<boolean>(true);
  const [testShift, setTestShift] = useState<string>('');
  const [testCampusId, setTestCampusId] = useState<string>(
    role === 'COORDINADOR' && user.campusId ? String(user.campusId) : ''
  );
  const [previewDist, setPreviewDist] = useState<DistributionPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Active Timed Resumable Test Runner
  const [activeSession, setActiveSession] = useState<{
    isPreview: boolean;
    attemptId: number | null;
    testId: number;
    title: string;
    durationMinutes: number;
    areaDistribution: Record<string, number>;
    expiresAtMs: number | null;
    contextGroups: Record<number, ContextGroupSummary>;
  } | null>(null);
  const [takeQuestions, setTakeQuestions] = useState<TakeQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<number, 'A' | 'B' | 'C' | 'D'>>({});
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'offline'>('idle');
  const [confirmUnanswered, setConfirmUnanswered] = useState(false);
  const [submittingFinish, setSubmittingFinish] = useState(false);
  const serverOffsetRef = useRef<number>(0);
  const autoFinishTriggeredRef = useRef<boolean>(false);
  const answersRef = useRef<Record<number, 'A' | 'B' | 'C' | 'D'>>({});
  answersRef.current = answers;

  // Reports
  const [studentReport, setStudentReport] = useState<AttemptReport | null>(null);
  const [teacherReport, setTeacherReport] = useState<TeacherReport | null>(null);
  const [onlyIncorrect, setOnlyIncorrect] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const testsRes = await authFetch('/api/diagnostic/tests');
      if (testsRes.ok) setTests(await testsRes.json());

      if (!isStudent) {
        const qs = new URLSearchParams();
        if (filterGrade) qs.set('gradeCode', filterGrade);
        if (filterArea) qs.set('area', filterArea);
        const [qRes, cRes] = await Promise.all([
          authFetch(`/api/questions?${qs.toString()}`),
          authFetch(`/api/question-contexts?${qs.toString()}`),
        ]);
        if (qRes.ok) setQuestions(await qRes.json());
        if (cRes.ok) setContexts(await cRes.json());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando datos.');
    }
  }, [isStudent, filterGrade, filterArea]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Debounced ICFES distribution preview
  useEffect(() => {
    if (!canManage || tab !== 'tests' || !testGradeId || testTotalQ < 1) return;
    const handle = window.setTimeout(async () => {
      setLoadingPreview(true);
      try {
        const res = await authFetch('/api/diagnostic/tests/preview-distribution', {
          method: 'POST',
          body: JSON.stringify({
            gradeId: Number(testGradeId),
            totalQuestions: Math.max(1, Math.min(150, Number(testTotalQ) || 1)),
            adjustToEqualMultiple: adjustEqual,
          }),
        });
        if (res.ok) {
          setPreviewDist(await res.json());
        } else {
          setPreviewDist(null);
        }
      } catch {
        setPreviewDist(null);
      } finally {
        setLoadingPreview(false);
      }
    }, 300);
    return () => window.clearTimeout(handle);
  }, [canManage, tab, testGradeId, testTotalQ, adjustEqual]);

  const syncAnswersToServer = useCallback(
    async (attemptId: number, map: Record<number, 'A' | 'B' | 'C' | 'D'>) => {
      if (Object.keys(map).length === 0) return;
      setSaveStatus('saving');
      try {
        const res = await authFetch(`/api/diagnostic/attempts/${attemptId}/autosave`, {
          method: 'PATCH',
          body: JSON.stringify({ answers: map }),
        });
        if (!res.ok) {
          setSaveStatus('offline');
          return;
        }
        const json = await res.json();
        if (json.alreadyFinished && json.report) {
          try {
            window.localStorage.removeItem(draftKey(attemptId));
          } catch {
            // ignore storage errors
          }
          setActiveSession(null);
          setTakeQuestions([]);
          setStudentReport(json.report);
          void loadAll();
          return;
        }
        setSaveStatus('saved');
      } catch {
        setSaveStatus('offline');
      }
    },
    [loadAll]
  );

  // Flush localStorage draft whenever browser regains connectivity
  useEffect(() => {
    if (!activeSession || activeSession.isPreview || !activeSession.attemptId) return;
    const aid = activeSession.attemptId;
    const onOnline = () => {
      void syncAnswersToServer(aid, answersRef.current);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [activeSession, syncAnswersToServer]);

  const finishAttempt = useCallback(
    async (timedOut = false) => {
      if (!activeSession || activeSession.isPreview || !activeSession.attemptId) return;
      if (submittingFinish) return;
      setSubmittingFinish(true);
      setError('');
      const aid = activeSession.attemptId;
      try {
        const res = await authFetch(`/api/diagnostic/attempts/${aid}/finish`, {
          method: 'POST',
          body: JSON.stringify({
            answers: answersRef.current,
            timedOut,
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'No se pudo finalizar y calificar la prueba.');
        try {
          window.localStorage.removeItem(draftKey(aid));
        } catch {
          // ignore
        }
        setActiveSession(null);
        setTakeQuestions([]);
        setConfirmUnanswered(false);
        setOnlyIncorrect(false);
        setStudentReport(json);
        setMsg(
          timedOut
            ? 'El tiempo llegó a cero. Tu prueba fue enviada y calificada automáticamente con tus respuestas guardadas.'
            : 'Prueba diagnóstica finalizada. Ya puedes revisar tu retroalimentación y plan de mejoramiento.'
        );
        void loadAll();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Error enviando la prueba. Revisa tu conexión e intenta de nuevo.');
      } finally {
        setSubmittingFinish(false);
      }
    },
    [activeSession, submittingFinish, loadAll]
  );

  // Server-authoritative live countdown timer
  useEffect(() => {
    if (!activeSession || activeSession.isPreview || !activeSession.expiresAtMs) {
      setRemainingSec(null);
      return;
    }
    autoFinishTriggeredRef.current = false;
    const tick = () => {
      const serverNow = Date.now() + serverOffsetRef.current;
      const secs = Math.max(0, Math.ceil((activeSession.expiresAtMs! - serverNow) / 1000));
      setRemainingSec(secs);
      if (secs <= 0 && !autoFinishTriggeredRef.current) {
        autoFinishTriggeredRef.current = true;
        void finishAttempt(true);
      }
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [activeSession, finishAttempt]);

  const openNewQuestion = () => {
    setEditingId(null);
    const docenteGrade =
      role === 'DOCENTE' && user.assignedGradeId
        ? bootstrap.grades.find((g) => g.id === user.assignedGradeId)?.code ?? '7'
        : '7';
    setQForm({ ...EMPTY_FORM, gradeCode: docenteGrade });
    setShowQModal(true);
  };

  const openEditQuestion = (q: QuestionRow) => {
    setEditingId(q.id);
    setQForm({
      gradeCode: q.gradeCode,
      area: q.area,
      dbaText: q.dbaText,
      competency: q.competency,
      component: q.component,
      level: q.level || '',
      evidence: q.evidence,
      context: q.context || '',
      prompt: q.prompt,
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      correctOption: q.correctOption || 'A',
      imageDataUrl: q.imageDataUrl || '',
    });
    setShowQModal(true);
  };

  const handleQuestionImageUpload = async (file: File | null) => {
    if (!file) return;
    setError('');
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 1200, 0.82);
      setQForm((prev) => ({ ...prev, imageDataUrl: dataUrl }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la imagen.');
    }
  };

  const handleContextImageAdd = async (file: File | null) => {
    if (!file) return;
    if (ctxImages.length >= 6) {
      setError('Se permiten máximo 6 imágenes por estímulo ICFES.');
      return;
    }
    setError('');
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 1200, 0.82);
      setCtxImages((prev) => [
        ...prev,
        { id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, dataUrl, caption: '' },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo agregar la imagen al estímulo.');
    }
  };

  const handleBundleQuestionImageUpload = async (qDraftId: string, file: File | null) => {
    if (!file) return;
    setError('');
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 1200, 0.82);
      setCtxQuestions((prev) => prev.map((q) => (q.id === qDraftId ? { ...q, imageDataUrl: dataUrl } : q)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la imagen de la pregunta.');
    }
  };

  const handleSaveBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    if (!ctxBodyText.trim() && ctxImages.length === 0) {
      setError('Ingresa el texto de lectura/estímulo o agrega al menos una imagen.');
      return;
    }
    if (ctxQuestions.length < 2) {
      setError('Un bloque ICFES 1+3 requiere al menos 2 preguntas vinculadas.');
      return;
    }
    setSavingBundle(true);
    try {
      const res = await authFetch('/api/question-contexts/bundle', {
        method: 'POST',
        body: JSON.stringify({
          title: ctxTitle.trim(),
          gradeCode: ctxGradeCode.trim(),
          area: ctxArea.trim(),
          bodyText: ctxBodyText.trim(),
          images: ctxImages,
          questions: ctxQuestions.map(({ id: _omit, ...rest }) => ({
            ...rest,
            dbaText: rest.dbaText.trim() || `DBA ${ctxArea}`,
            competency: rest.competency.trim() || 'Comprensión lectora / análisis',
            component: rest.component.trim() || 'Interpretación de texto e imagen',
            evidence: rest.evidence.trim() || 'Sustenta su respuesta con base en el estímulo compartido.',
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo guardar el bloque ICFES 1+3.');
      setMsg(`Bloque ICFES "${ctxTitle.trim()}" guardado con ${ctxQuestions.length} preguntas vinculadas.`);
      setCtxTitle('');
      setCtxBodyText('');
      setCtxImages([]);
      setCtxQuestions([makeBundleQuestionDraft(), makeBundleQuestionDraft(), makeBundleQuestionDraft()]);
      void loadAll();
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : 'Error guardando bloque ICFES.');
    } finally {
      setSavingBundle(false);
    }
  };

  const handleDeleteContext = async (id: number) => {
    const res = await authFetch(`/api/question-contexts/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setDeleteCtxConfirm(null);
      setMsg('Bloque ICFES 1+3 eliminado.');
      void loadAll();
    } else {
      const j = await res.json().catch(() => ({}));
      setError(j.error || 'No se pudo eliminar el bloque.');
    }
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      const url = editingId ? `/api/questions/${editingId}` : '/api/questions';
      const res = await authFetch(url, {
        method: editingId ? 'PATCH' : 'POST',
        body: JSON.stringify(qForm),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo guardar la pregunta.');
      setMsg(editingId ? 'Pregunta actualizada.' : 'Pregunta agregada al banco.');
      setShowQModal(false);
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando pregunta.');
    }
  };

  const handleDeleteQuestion = async (id: number) => {
    const res = await authFetch(`/api/questions/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setMsg('Pregunta eliminada del banco activo.');
      void loadAll();
    }
  };

  const handleCreateTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      const res = await authFetch('/api/diagnostic/tests', {
        method: 'POST',
        body: JSON.stringify({
          title: testTitle.trim(),
          gradeId: Number(testGradeId),
          totalQuestions: Number(testTotalQ),
          durationMinutes: Math.max(5, Math.min(300, Number(testDurationMin) || 60)),
          adjustToEqualMultiple: adjustEqual,
          periodId: selectedPeriodId || bootstrap.periods[0]?.id,
          campusId: testCampusId ? Number(testCampusId) : null,
          shift: testShift || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo crear la prueba.');
      const distText = Object.entries(json.areaDistribution || {})
        .map(([a, n]) => `${a}: ${n}`)
        .join(', ');
      setMsg(
        `Prueba ICFES creada con ${json.actualTotal} preguntas y ${json.durationMinutes} min (${distText}).`
      );
      setTestTitle('');
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creando prueba.');
    }
  };

  const handleDeleteTest = async (id: number) => {
    const res = await authFetch(`/api/diagnostic/tests/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setDeleteConfirmId(null);
      setMsg('Prueba diagnóstica eliminada.');
      void loadAll();
    }
  };

  const startOrResumeTest = async (t: DiagnosticTestRow) => {
    setError('');
    setMsg('');
    setStudentReport(null);
    setTeacherReport(null);
    setConfirmUnanswered(false);
    try {
      const res = await authFetch(`/api/diagnostic/tests/${t.id}/start`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'No se pudo abrir la prueba.');
        return;
      }
      if (json.alreadyFinished && json.report) {
        setOnlyIncorrect(false);
        setStudentReport(json.report);
        void loadAll();
        return;
      }

      const serverAnswers: Record<number, 'A' | 'B' | 'C' | 'D'> = {};
      for (const [k, v] of Object.entries(json.savedAnswers || {})) {
        if (v === 'A' || v === 'B' || v === 'C' || v === 'D') {
          serverAnswers[Number(k)] = v;
        }
      }

      let mergedAnswers = { ...serverAnswers };
      if (!json.isPreview && json.attemptId) {
        // Compute clock skew offset against server authoritative remainingSeconds
        if (json.expiresAt && typeof json.remainingSeconds === 'number') {
          const expiresMs = new Date(json.expiresAt).getTime();
          const estimatedServerNow = expiresMs - json.remainingSeconds * 1000;
          serverOffsetRef.current = estimatedServerNow - Date.now();
        } else {
          serverOffsetRef.current = 0;
        }

        // Merge any offline localStorage draft
        try {
          const rawLocal = window.localStorage.getItem(draftKey(json.attemptId));
          if (rawLocal) {
            const parsed = JSON.parse(rawLocal) as Record<string, string>;
            const localValid: Record<number, 'A' | 'B' | 'C' | 'D'> = {};
            let hasExtra = false;
            for (const [k, v] of Object.entries(parsed)) {
              if (v === 'A' || v === 'B' || v === 'C' || v === 'D') {
                const nKey = Number(k);
                localValid[nKey] = v;
                if (!serverAnswers[nKey]) hasExtra = true;
              }
            }
            mergedAnswers = { ...localValid, ...serverAnswers };
            if (hasExtra) {
              void syncAnswersToServer(json.attemptId, mergedAnswers);
            }
          }
        } catch {
          // ignore localStorage read errors
        }

        if (json.resumed) {
          setMsg('Se retomó tu intento en curso con todas tus respuestas guardadas.');
        }
      }

      setAnswers(mergedAnswers);
      setTakeQuestions(json.questions || []);
      setSaveStatus(!json.isPreview && Object.keys(mergedAnswers).length > 0 ? 'saved' : 'idle');
      setActiveSession({
        isPreview: Boolean(json.isPreview),
        attemptId: json.attemptId ?? null,
        testId: json.test.id,
        title: json.test.title,
        durationMinutes: json.test.durationMinutes || 60,
        areaDistribution: json.test.areaDistribution || {},
        expiresAtMs: json.expiresAt ? new Date(json.expiresAt).getTime() : null,
        contextGroups: json.contextGroups || {},
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error abriendo la prueba.');
    }
  };

  const handleSelectAnswer = (qId: number, opt: 'A' | 'B' | 'C' | 'D') => {
    const next = { ...answers, [qId]: opt };
    setAnswers(next);
    setConfirmUnanswered(false);
    if (activeSession && !activeSession.isPreview && activeSession.attemptId) {
      try {
        window.localStorage.setItem(draftKey(activeSession.attemptId), JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      void syncAnswersToServer(activeSession.attemptId, next);
    }
  };

  const openStudentReport = async (attemptId: number) => {
    setError('');
    setMsg('');
    const res = await authFetch(`/api/diagnostic/attempts/${attemptId}/report`);
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo cargar el informe.');
      return;
    }
    setOnlyIncorrect(false);
    setStudentReport(json);
  };

  const openTeacherReport = async (testId: number) => {
    setError('');
    setMsg('');
    setStudentReport(null);
    const res = await authFetch(`/api/diagnostic/tests/${testId}/teacher-report`);
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo generar el informe docente.');
      return;
    }
    setTeacherReport(json);
  };

  const distinctAreas = Array.from(new Set(questions.map((q) => q.area).filter(Boolean))).sort();
  const answeredCount = takeQuestions.filter((q) => Boolean(answers[q.id])).length;
  const isUrgentRed = remainingSec !== null && remainingSec <= 60;
  const isUrgentAmber = remainingSec !== null && remainingSec > 60 && remainingSec <= 300;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Formato ICFES Saber (puntaje 0–500) · Áreas fundamentales equitativas · Temporizador reanudable
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
            {isStudent ? 'Mis pruebas diagnósticas ICFES' : 'Banco de preguntas y pruebas diagnósticas ICFES'}
          </h1>
        </div>
        {!isStudent && !activeSession && !studentReport && !teacherReport && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setTab('tests')}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium ${tab === 'tests' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'}`}
            >
              Pruebas diagnósticas
            </button>
            <button
              onClick={() => setTab('bank')}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium ${tab === 'bank' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'}`}
            >
              Banco de preguntas ({questions.length})
            </button>
            <button
              onClick={() => setTab('contexts')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium ${tab === 'contexts' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'}`}
            >
              <Layers className="h-3.5 w-3.5" /> Bloques ICFES 1+3 ({contexts.length})
            </button>
          </div>
        )}
      </div>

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

      {/* ==================== STUDENT FEEDBACK & IMPROVEMENT PLAN REPORT ==================== */}
      {studentReport && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              onClick={() => {
                setStudentReport(null);
                // Keep teacherReport open if staff clicked into a student row
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {teacherReport ? 'Volver al informe docente' : 'Volver a mis pruebas'}
            </button>
            <span className="text-xs text-slate-500">
              {studentReport.attempt.studentName} · Curso {studentReport.attempt.courseCode || '—'} ·{' '}
              {studentReport.attempt.status === 'EXPIRADA' ? 'Finalizada por tiempo' : 'Finalizada'}
            </span>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="border-b border-slate-200 pb-4">
              <p className="text-xs font-medium text-[#0A5EB0]">Retroalimentación individual y plan de mejoramiento</p>
              <h2 className="mt-0.5 font-display text-xl font-semibold text-slate-900">
                {studentReport.attempt.testTitle}
              </h2>
            </div>

            {/* KPIs */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] p-4">
                <div className="text-xs font-medium text-[#1A2B6D]">Puntaje global ICFES</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-3xl font-bold text-[#0A5EB0]">
                    {studentReport.icfes.globalScore}
                  </span>
                  <span className="font-mono text-sm text-slate-600">/ 500</span>
                </div>
                <div className={`mt-2 inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${levelClasses(studentReport.icfes.globalLevel.color)}`}>
                  {studentReport.icfes.globalLevel.label}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Equivalencia SIEE</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-3xl font-bold text-slate-900">
                    {studentReport.icfes.scoreScaled5.toFixed(1)}
                  </span>
                  <span className="font-mono text-sm text-slate-500">/ 5.0</span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">Escala institucional de valoración</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Preguntas correctas</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-3xl font-bold text-slate-900">
                    {studentReport.icfes.correctCount}
                  </span>
                  <span className="font-mono text-sm text-slate-500">
                    / {studentReport.icfes.totalQuestions} ({studentReport.icfes.accuracyPct}%)
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">
                  Pesos ICFES: Lectura, Mat., Sociales y Ciencias ×3 · Inglés ×1
                </div>
              </div>
            </div>

            {/* Area Scores 0-100 */}
            <div className="space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Puntaje por área fundamental ICFES (0–100)
              </h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {studentReport.icfes.areaScores.map((a) => (
                  <div key={a.area} className="rounded-lg border border-slate-200 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-slate-900">{a.area}</div>
                        <div className="text-[11px] text-slate-500">
                          {a.correct}/{a.total} aciertos · Peso ×{a.weight}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono text-base font-bold text-slate-900">{a.score100}/100</div>
                        <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${levelClasses(a.levelColor)}`}>
                          {a.levelCode} · {a.levelLabel}
                        </span>
                      </div>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full transition-all ${levelBarColor(a.levelColor)}`}
                        style={{ width: `${Math.max(2, a.score100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Personal Improvement Plan */}
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-[#0A5EB0]" />
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Plan de mejoramiento personalizado
                </h3>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {studentReport.improvementPlan.map((item, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/50 p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">{item.area}</span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${priorityClasses(item.priority)}`}>
                        Prioridad {item.priority}
                      </span>
                    </div>
                    <div className="text-xs font-medium text-[#0A5EB0]">{item.competency}</div>
                    <p className="text-[11px] text-slate-600">{item.diagnosis}</p>
                    <p className="text-[11px] font-medium text-slate-800">Meta: {item.goal}</p>
                    <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-700">
                      {item.actions.map((act, i) => (
                        <li key={i}>{act}</li>
                      ))}
                    </ul>
                    <div className="pt-1 text-[11px] text-slate-500">
                      <strong>Verificación:</strong> {item.verification}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Question-by-question feedback */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Retroalimentación pregunta por pregunta ({studentReport.details.length})
                </h3>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={onlyIncorrect}
                    onChange={(e) => setOnlyIncorrect(e.target.checked)}
                    className="accent-[#0A5EB0]"
                  />
                  Ver solo preguntas incorrectas
                </label>
              </div>
              <div className="space-y-3">
                {(() => {
                  const shownDetails = studentReport.details.filter((d) => !onlyIncorrect || !d.isCorrect);
                  const renderedGroups = new Set<number>();
                  return shownDetails.map((d, idx) => {
                    const groupId = d.contextGroupId ?? null;
                    const group = groupId && studentReport.contextGroups ? studentReport.contextGroups[groupId] : null;
                    const showGroupHeader = Boolean(group && !renderedGroups.has(group.id));
                    if (group) renderedGroups.add(group.id);
                    return (
                      <div key={d.questionId} className="space-y-2.5">
                        {showGroupHeader && group && (
                          <div className="rounded-xl border border-[#C6DCF2] bg-[#EDF5FC]/70 p-4 space-y-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-[#0A5EB0] px-2 py-0.5 text-[10px] font-semibold uppercase text-white">
                                Contexto ICFES 1+3
                              </span>
                              <span className="text-xs font-semibold text-[#1A2B6D]">{group.title}</span>
                            </div>
                            {group.bodyText && (
                              <p className="whitespace-pre-line text-xs leading-relaxed text-slate-800">{group.bodyText}</p>
                            )}
                            {group.images && group.images.length > 0 && (
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                {group.images.map((im) => (
                                  <figure key={im.id} className="rounded border border-slate-200 bg-white p-2 text-center">
                                    <img src={im.dataUrl} alt={im.caption || group.title} className="mx-auto max-h-56 object-contain rounded" />
                                    {im.caption && <figcaption className="mt-1 text-[10px] text-slate-500">{im.caption}</figcaption>}
                                  </figure>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        <div
                          className={`rounded-lg border p-4 space-y-2 ${d.isCorrect ? 'border-emerald-200 bg-emerald-50/30' : 'border-red-200 bg-red-50/30'}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="text-xs font-medium text-slate-600">
                              {idx + 1}. {d.area} · {d.competency}
                            </div>
                            {d.isCorrect ? (
                              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-700">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Correcta
                              </span>
                            ) : (
                              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-red-700">
                                <XCircle className="h-3.5 w-3.5" /> Incorrecta
                              </span>
                            )}
                          </div>
                          {d.context && !group && <p className="rounded bg-white/80 p-2 text-[11px] text-slate-600">{d.context}</p>}
                          {d.imageDataUrl && (
                            <img src={d.imageDataUrl} alt={`Imagen pregunta ${idx + 1}`} className="max-h-56 rounded border border-slate-200 bg-white object-contain p-1" />
                          )}
                          <p className="text-xs font-medium text-slate-900">{d.prompt}</p>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 text-[11px]">
                        {(['A', 'B', 'C', 'D'] as const).map((opt) => {
                          const text = opt === 'A' ? d.optionA : opt === 'B' ? d.optionB : opt === 'C' ? d.optionC : d.optionD;
                          const isKey = d.correctOption === opt;
                          const isPick = d.selectedOption === opt;
                          return (
                            <div
                              key={opt}
                              className={`rounded border px-2.5 py-1.5 ${
                                isKey
                                  ? 'border-emerald-400 bg-emerald-100/80 font-medium text-emerald-950'
                                  : isPick && !isKey
                                    ? 'border-red-300 bg-red-100/80 text-red-900'
                                    : 'border-slate-200 bg-white text-slate-700'
                              }`}
                            >
                              <span className="font-mono font-semibold">{opt}.</span> {text}
                              {isKey && <span className="ml-1.5 text-[10px] font-semibold">(Correcta)</span>}
                              {isPick && !isKey && <span className="ml-1.5 text-[10px] font-semibold">(Tu respuesta)</span>}
                            </div>
                          );
                        })}
                      </div>
                      <p className="rounded bg-white/90 px-3 py-2 text-[11px] text-slate-700 border border-slate-200">
                        <strong>Retroalimentación:</strong> {d.explanation}
                      </p>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TEACHER DIAGNOSTIC REPORT ==================== */}
      {!studentReport && teacherReport && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              onClick={() => setTeacherReport(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Volver a las pruebas
            </button>
            <span className="text-xs text-slate-500">
              Grado {teacherReport.test.gradeCode}° · {teacherReport.test.totalQuestions} preguntas ·{' '}
              {teacherReport.test.durationMinutes} min
            </span>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="border-b border-slate-200 pb-4">
              <p className="text-xs font-medium text-[#0A5EB0]">Informe diagnóstico docente de puntos de mejora</p>
              <h2 className="mt-0.5 font-display text-xl font-semibold text-slate-900">
                {teacherReport.test.title}
              </h2>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] p-3.5">
                <div className="text-[11px] font-medium text-[#1A2B6D]">Promedio global ICFES</div>
                <div className="mt-1 font-mono text-2xl font-bold text-[#0A5EB0]">
                  {teacherReport.summary.avgGlobalIcfes}
                  <span className="text-xs font-normal text-slate-500"> /500</span>
                </div>
                <div className="text-[11px] text-slate-600">{teacherReport.summary.avgGlobalLevel.code}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-600">Promedio SIEE</div>
                <div className="mt-1 font-mono text-2xl font-bold text-slate-900">
                  {teacherReport.summary.avgScaled5.toFixed(2)}
                  <span className="text-xs font-normal text-slate-500"> /5.0</span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-600">Evaluados</div>
                <div className="mt-1 font-mono text-2xl font-bold text-emerald-700">
                  {teacherReport.summary.totalEvaluated}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-600">En progreso</div>
                <div className="mt-1 font-mono text-2xl font-bold text-amber-700">
                  {teacherReport.summary.inProgressCount}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-600">Expiradas por tiempo</div>
                <div className="mt-1 font-mono text-2xl font-bold text-slate-700">
                  {teacherReport.summary.expiredCount}
                </div>
              </div>
            </div>

            {/* Level distribution & Area Breakdown */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Distribución por nivel global ICFES
                </h3>
                {(['Superior', 'Alto', 'Básico', 'Bajo'] as const).map((lvl) => {
                  const count = teacherReport.summary.levelDistribution[lvl] ?? 0;
                  const pct =
                    teacherReport.summary.totalEvaluated > 0
                      ? Math.round((count / teacherReport.summary.totalEvaluated) * 100)
                      : 0;
                  const color =
                    lvl === 'Superior'
                      ? 'emerald'
                      : lvl === 'Alto'
                        ? 'blue'
                        : lvl === 'Básico'
                          ? 'amber'
                          : 'red';
                  return (
                    <div key={lvl} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium text-slate-700">{lvl}</span>
                        <span className="font-mono text-slate-600">
                          {count} est. ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                        <div className={`h-full ${levelBarColor(color)}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Desempeño promedio por área (0–100)
                </h3>
                {teacherReport.areaBreakdown.length === 0 ? (
                  <p className="text-xs text-slate-500">Aún no hay respuestas registradas.</p>
                ) : (
                  teacherReport.areaBreakdown.map((a) => (
                    <div key={a.area} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800">{a.area}</span>
                        <span className="font-mono text-slate-600">
                          {a.avgScore100}/100 ({a.levelCode})
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                        <div className={`h-full ${levelBarColor(a.levelColor)}`} style={{ width: `${a.avgScore100}%` }} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Teacher Improvement Plan */}
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-[#0A5EB0]" />
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Plan de mejoramiento pedagógico para el docente
                </h3>
              </div>
              {teacherReport.improvementPlan.length === 0 ? (
                <p className="text-xs text-slate-500">Se generará cuando al menos un estudiante finalice la prueba.</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {teacherReport.improvementPlan.map((item, idx) => (
                    <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/50 p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">{item.area}</span>
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${priorityClasses(item.priority)}`}>
                          {item.priority}
                        </span>
                      </div>
                      <div className="text-xs font-medium text-[#0A5EB0]">{item.competency}</div>
                      <p className="text-[11px] text-slate-600">{item.diagnosis}</p>
                      <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-700">
                        {item.actions.map((act, i) => (
                          <li key={i}>{act}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Question error breakdown (weakest first) */}
            <div className="space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Análisis de preguntas (ordenadas de mayor a menor dificultad)
              </h3>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Área / Competencia</th>
                      <th className="px-3 py-2.5">Pregunta</th>
                      <th className="px-3 py-2.5 text-center">Acierto</th>
                      <th className="px-3 py-2.5 text-center">Clave</th>
                      <th className="px-3 py-2.5 text-center">Distractores (A/B/C/D/N)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {teacherReport.questionStats.map((qs) => (
                      <tr key={qs.questionId} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 align-top">
                          <div className="font-medium text-slate-900">{qs.area}</div>
                          <div className="text-[11px] text-slate-500">{qs.competency}</div>
                        </td>
                        <td className="max-w-sm px-3 py-2.5 text-slate-800">{qs.prompt}</td>
                        <td className="px-3 py-2.5 text-center font-mono">
                          <span className={qs.accuracyPct < 50 ? 'font-bold text-red-700' : qs.accuracyPct < 75 ? 'font-semibold text-amber-700' : 'text-emerald-700'}>
                            {qs.accuracyPct}%
                          </span>
                          <div className="text-[10px] text-slate-500">
                            {qs.correctCount}/{qs.totalResponses}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono font-semibold text-[#0A5EB0]">
                          {qs.correctOption}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {qs.counts.A} / {qs.counts.B} / {qs.counts.C} / {qs.counts.D} / {qs.counts.N}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Students Table */}
            <div className="space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Resultados por estudiante ({teacherReport.students.length})
              </h3>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Estudiante</th>
                      <th className="px-3 py-2.5">Curso</th>
                      <th className="px-3 py-2.5">Estado</th>
                      <th className="px-3 py-2.5 text-center">ICFES</th>
                      <th className="px-3 py-2.5 text-center">SIEE</th>
                      <th className="px-3 py-2.5">Áreas a reforzar</th>
                      <th className="px-3 py-2.5 text-right">Detalle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {teacherReport.students.map((st) => (
                      <tr key={st.attemptId} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900">{st.studentName}</div>
                          <div className="font-mono text-[10px] text-slate-500">{st.documentNumber}</div>
                        </td>
                        <td className="px-3 py-2.5 font-mono">{st.courseCode}</td>
                        <td className="px-3 py-2.5 text-[11px]">{st.status}</td>
                        <td className="px-3 py-2.5 text-center font-mono font-bold text-[#0A5EB0]">
                          {st.icfesGlobalScore ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono">
                          {st.scoreScaled !== null ? st.scoreScaled.toFixed(1) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-600">
                          {st.weakAreas.length > 0 ? st.weakAreas.join(', ') : 'Sin áreas críticas'}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {st.status !== 'EN_PROGRESO' ? (
                            <button
                              onClick={() => openStudentReport(st.attemptId)}
                              className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline font-medium"
                            >
                              <Eye className="h-3.5 w-3.5" /> Informe
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">En curso</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {teacherReport.students.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                          Ningún estudiante ha iniciado esta prueba todavía.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== ACTIVE TIMED RESUMABLE TEST RUNNER ==================== */}
      {!studentReport && !teacherReport && activeSession && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-4 shadow-sm">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">{activeSession.title}</h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <Shuffle className="h-3.5 w-3.5" /> {answeredCount}/{takeQuestions.length} respondidas
                </span>
                {!activeSession.isPreview && saveStatus === 'saved' && (
                  <span className="text-emerald-700 font-medium">Guardado en el servidor</span>
                )}
                {!activeSession.isPreview && saveStatus === 'saving' && (
                  <span className="text-[#0A5EB0]">Guardando...</span>
                )}
                {!activeSession.isPreview && saveStatus === 'offline' && (
                  <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                    <CloudOff className="h-3.5 w-3.5" /> Sin conexión · respaldo local activo
                  </span>
                )}
                {activeSession.isPreview && (
                  <span className="text-amber-700 font-medium">Vista previa docente</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-3">
              {!activeSession.isPreview && remainingSec !== null && (
                <div
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-base font-bold tabular-nums ${
                    isUrgentRed
                      ? 'border-red-300 bg-red-50 text-red-700'
                      : isUrgentAmber
                        ? 'border-amber-300 bg-amber-50 text-amber-800'
                        : 'border-[#C6DCF2] bg-[#EDF5FC] text-[#0A5EB0]'
                  }`}
                >
                  <Clock className="h-4 w-4" />
                  {formatCountdown(remainingSec)}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setActiveSession(null);
                  setTakeQuestions([]);
                  setConfirmUnanswered(false);
                  void loadAll();
                }}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {activeSession.isPreview ? 'Cerrar vista previa' : 'Guardar y salir'}
              </button>
            </div>
          </div>

          {!activeSession.isPreview && (
            <div className="border-b border-slate-100 bg-slate-50 px-6 py-2 text-[11px] text-slate-600">
              Tus respuestas se guardan automáticamente. Si pierdes internet o cierras la ventana, podrás retomar la prueba desde el botón <strong>Retomar prueba</strong> antes de que termine el contador.
            </div>
          )}

          <div className="p-6 space-y-6">
            {(() => {
              let prevGroupId: number | null = null;
              return takeQuestions.map((q, idx) => {
                const groupId = q.contextGroupId ?? null;
                const group = groupId && activeSession.contextGroups ? activeSession.contextGroups[groupId] : null;
                const isNewGroup = Boolean(group && groupId !== prevGroupId);
                prevGroupId = groupId;
                const groupCount = group ? takeQuestions.filter((x) => x.contextGroupId === group.id).length : 0;
                return (
                  <div key={q.id} className="space-y-3 border-b border-slate-100 pb-5 last:border-b-0">
                    {isNewGroup && group && (
                      <div className="rounded-xl border-2 border-[#C6DCF2] bg-[#EDF5FC]/70 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-[#0A5EB0] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                              Lectura / Estímulo ICFES 1+3
                            </span>
                            <span className="font-display text-sm font-semibold text-[#1A2B6D]">{group.title}</span>
                          </div>
                          <span className="text-[11px] font-medium text-[#0A5EB0]">
                            Responde las siguientes {groupCount} preguntas con base en este contexto
                          </span>
                        </div>
                        {group.bodyText && (
                          <p className="whitespace-pre-line rounded-lg border border-[#C6DCF2] bg-white p-3.5 text-xs leading-relaxed text-slate-800">
                            {group.bodyText}
                          </p>
                        )}
                        {group.images && group.images.length > 0 && (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            {group.images.map((im) => (
                              <figure key={im.id} className="rounded-lg border border-[#C6DCF2] bg-white p-2 text-center">
                                <img src={im.dataUrl} alt={im.caption || group.title} className="mx-auto max-h-64 rounded object-contain" />
                                {im.caption && <figcaption className="mt-1.5 text-[11px] text-slate-600">{im.caption}</figcaption>}
                              </figure>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#0A5EB0]">
                        Pregunta {idx + 1} · {q.area} · {q.competency}
                        {group && (
                          <span className="ml-2 rounded bg-[#EDF5FC] px-1.5 py-0.5 text-[10px] text-[#1A2B6D]">
                            Grupo: {group.title}
                          </span>
                        )}
                      </span>
                      {answers[q.id] && (
                        <span className="font-mono text-[11px] font-semibold text-emerald-700">
                          Marcada: {answers[q.id]}
                        </span>
                      )}
                    </div>
                    {q.context && !group && <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{q.context}</p>}
                    {q.imageDataUrl && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-center">
                        <img src={q.imageDataUrl} alt={`Imagen pregunta ${idx + 1}`} className="mx-auto max-h-72 rounded object-contain" />
                      </div>
                    )}
                    <p className="text-sm font-medium text-slate-900">{q.prompt}</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(['A', 'B', 'C', 'D'] as const).map((opt) => {
                        const text = opt === 'A' ? q.optionA : opt === 'B' ? q.optionB : opt === 'C' ? q.optionC : q.optionD;
                        const selected = answers[q.id] === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => handleSelectAnswer(q.id, opt)}
                            className={`flex items-start gap-2 rounded-lg border p-3 text-left text-xs transition-colors ${
                              selected
                                ? 'border-[#0A5EB0] bg-[#EDF5FC] text-[#0A5EB0] font-medium'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <span className="font-mono font-semibold">{opt}.</span>
                            <span>{text}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              });
            })()}

            {!activeSession.isPreview && (
              <div className="space-y-3 border-t border-slate-200 pt-4">
                {confirmUnanswered && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                    <span>
                      Tienes <strong>{takeQuestions.length - answeredCount}</strong> preguntas sin responder. ¿Deseas finalizar y calificar así?
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmUnanswered(false)}
                        className="rounded border border-amber-400 bg-white px-3 py-1 font-medium"
                      >
                        Seguir respondiendo
                      </button>
                      <button
                        type="button"
                        disabled={submittingFinish}
                        onClick={() => void finishAttempt(false)}
                        className="rounded bg-[#0A5EB0] px-3 py-1 font-medium text-white"
                      >
                        Finalizar de todas formas
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submittingFinish}
                    onClick={() => {
                      if (answeredCount < takeQuestions.length) {
                        setConfirmUnanswered(true);
                      } else {
                        void finishAttempt(false);
                      }
                    }}
                    className="rounded-lg bg-[#0A5EB0] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#084C8F] disabled:opacity-60"
                  >
                    {submittingFinish
                      ? 'Calificando prueba...'
                      : `Finalizar prueba y ver retroalimentación (${answeredCount}/${takeQuestions.length})`}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TESTS TAB ==================== */}
      {!studentReport && !teacherReport && !activeSession && tab === 'tests' && (
        <div className="space-y-6">
          {canManage && (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Crear nueva prueba diagnóstica ICFES
                </h2>
                <p className="text-xs text-slate-500">
                  Selecciona el grado destino, la cantidad de preguntas y el tiempo total. El sistema distribuye equitativamente entre las 5 áreas fundamentales ICFES y entrega puntaje global 0–500.
                </p>
              </div>
              <form onSubmit={handleCreateTest} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
                  <input
                    required
                    value={testTitle}
                    onChange={(e) => setTestTitle(e.target.value)}
                    placeholder="Título (ej. Simulacro ICFES Periodo 1)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs lg:col-span-2"
                  />
                  <select
                    value={testGradeId}
                    disabled={role === 'DOCENTE' && Boolean(user.assignedGradeId)}
                    onChange={(e) => setTestGradeId(Number(e.target.value))}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs disabled:bg-slate-100"
                  >
                    {bootstrap.grades.map((g) => (
                      <option key={g.id} value={g.id}>Grado {g.code}° ({g.name})</option>
                    ))}
                  </select>
                  <div>
                    <input
                      required
                      type="number"
                      min={1}
                      max={150}
                      value={testTotalQ}
                      onChange={(e) => setTestTotalQ(Number(e.target.value))}
                      placeholder="Preguntas"
                      title="Total de preguntas"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="relative">
                    <input
                      required
                      type="number"
                      min={5}
                      max={300}
                      value={testDurationMin}
                      onChange={(e) => setTestDurationMin(Number(e.target.value))}
                      placeholder="Minutos"
                      title="Tiempo total en minutos"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs pr-10"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-2 text-[11px] text-slate-400">min</span>
                  </div>
                  <select
                    value={testShift}
                    onChange={(e) => setTestShift(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="">Todas las jornadas</option>
                    <option value="Mañana">Mañana</option>
                    <option value="Tarde">Tarde</option>
                  </select>
                </div>

                {/* Live ICFES Distribution Preview */}
                <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC]/60 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1A2B6D]">
                      <input
                        type="checkbox"
                        checked={adjustEqual}
                        onChange={(e) => setAdjustEqual(e.target.checked)}
                        className="accent-[#0A5EB0]"
                      />
                      Ajustar automáticamente para repartir igual número de preguntas por área
                    </label>
                    {loadingPreview ? (
                      <span className="text-[11px] text-slate-500">Calculando distribución...</span>
                    ) : previewDist ? (
                      <span className="font-mono text-[11px] font-semibold text-[#0A5EB0]">
                        Total final: {previewDist.adjustedTotal} preg. ({previewDist.totalAvailable} disp. en grado {previewDist.gradeCode}°)
                      </span>
                    ) : null}
                  </div>

                  {previewDist && (
                    <>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                        {ICFES_FUNDAMENTAL_AREAS.map((areaDef) => {
                          const avail = previewDist.availableCounts[areaDef.name] ?? 0;
                          const assigned = previewDist.distribution[areaDef.name] ?? 0;
                          return (
                            <div
                              key={areaDef.name}
                              className={`rounded border px-2.5 py-2 text-[11px] ${
                                avail > 0 ? 'border-slate-200 bg-white' : 'border-amber-200 bg-amber-50/70'
                              }`}
                            >
                              <div className="font-semibold text-slate-800 truncate">{areaDef.name}</div>
                              <div className="mt-0.5 flex items-center justify-between font-mono">
                                <span className="text-[#0A5EB0] font-bold">{assigned} preg.</span>
                                <span className="text-slate-400">disp. {avail}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {previewDist.missingFundamentalAreas.length > 0 && (
                        <div className="flex items-start gap-1.5 text-[11px] text-amber-800">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          <span>
                            Áreas ICFES sin preguntas en grado {previewDist.gradeCode}°:{' '}
                            {previewDist.missingFundamentalAreas.join(', ')}. El reparto se equilibrará entre las áreas disponibles.
                          </span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  {role === 'RECTOR' ? (
                    <select
                      value={testCampusId}
                      onChange={(e) => setTestCampusId(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                    >
                      <option value="">Todas las sedes</option>
                      {bootstrap.campuses.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  ) : (
                    <span />
                  )}
                  <button
                    type="submit"
                    disabled={previewDist !== null && previewDist.totalAvailable === 0}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
                  >
                    <Shuffle className="h-3.5 w-3.5" /> Generar prueba ICFES
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Pruebas disponibles ({tests.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {tests.map((t) => (
                <div key={t.id} className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center">
                  <div className="space-y-1">
                    <div className="font-medium text-slate-900">{t.title}</div>
                    <div className="text-xs text-slate-500">
                      ICFES · Grado {t.gradeCode}° · {t.campusName} {t.shift ? `· Jornada ${t.shift}` : ''} ·{' '}
                      <strong>{t.totalQuestions} preguntas</strong> · <strong>{t.durationMinutes ?? 60} min</strong>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {Object.entries(t.areaDistribution || {})
                        .map(([a, n]) => `${a}: ${n}`)
                        .join(' | ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {isStudent ? (
                      t.alreadySubmitted && t.myAttemptId ? (
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="font-mono text-xs font-semibold text-emerald-700">
                            ICFES: {t.myIcfesGlobalScore ?? '—'}/500 · Nota: {t.myScore?.toFixed(1) ?? '—'}
                          </span>
                          <button
                            onClick={() => openStudentReport(t.myAttemptId!)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#0A5EB0] bg-[#EDF5FC] px-3 py-1.5 text-xs font-medium text-[#0A5EB0] hover:bg-[#dbeaf9]"
                          >
                            <Target className="h-3.5 w-3.5" /> Ver informe y plan de mejora
                          </button>
                        </div>
                      ) : t.myAttemptStatus === 'EN_PROGRESO' ? (
                        <button
                          onClick={() => startOrResumeTest(t)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-700"
                        >
                          <Clock className="h-3.5 w-3.5" />
                          Retomar prueba ({formatCountdown(t.myRemainingSeconds ?? 0)})
                        </button>
                      ) : (
                        <button
                          onClick={() => startOrResumeTest(t)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
                        >
                          <Play className="h-3.5 w-3.5" /> Presentar prueba
                        </button>
                      )
                    ) : (
                      <>
                        <span className="font-mono text-xs text-slate-500">{t.attemptsCount ?? 0} eval.</span>
                        <button
                          onClick={() => openTeacherReport(t.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#0A5EB0] bg-[#EDF5FC] px-2.5 py-1.5 text-xs font-medium text-[#0A5EB0] hover:bg-[#dbeaf9]"
                        >
                          <BarChart3 className="h-3.5 w-3.5" /> Informe docente
                        </button>
                        <button
                          onClick={() => startOrResumeTest(t)}
                          className="text-xs font-medium text-slate-700 hover:underline"
                        >
                          Vista previa
                        </button>
                        {deleteConfirmId === t.id ? (
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <button
                              onClick={() => handleDeleteTest(t.id)}
                              className="rounded bg-red-600 px-2 py-1 font-medium text-white"
                            >
                              Confirmar
                            </button>
                            <button
                              onClick={() => setDeleteConfirmId(null)}
                              className="text-slate-600 hover:underline"
                            >
                              Cancelar
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => setDeleteConfirmId(t.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Eliminar
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
              {tests.length === 0 && (
                <div className="px-5 py-8 text-center text-xs text-slate-500">
                  No hay pruebas diagnósticas disponibles en tu alcance.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== BANK TAB (14-COLUMN CRUD) ==================== */}
      {!studentReport && !teacherReport && !activeSession && !isStudent && tab === 'bank' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <select
                value={filterGrade}
                onChange={(e) => setFilterGrade(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="">Todos los grados</option>
                {bootstrap.grades.map((g) => (
                  <option key={g.id} value={g.code}>Grado {g.code}°</option>
                ))}
              </select>
              <select
                value={filterArea}
                onChange={(e) => setFilterArea(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="">Todas las áreas</option>
                {distinctAreas.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            </div>
            <button
              onClick={openNewQuestion}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
            >
              <Plus className="h-3.5 w-3.5" /> Nueva pregunta
            </button>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-3">Grado</th>
                  <th className="px-3 py-3">Área</th>
                  <th className="px-3 py-3">Competencia / Componente</th>
                  <th className="px-3 py-3">Nivel</th>
                  <th className="px-3 py-3">Pregunta</th>
                  <th className="px-3 py-3 text-center">Clave</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {questions.map((q) => (
                  <tr key={q.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-medium">{q.gradeCode}°</td>
                    <td className="px-3 py-3">{q.area}</td>
                    <td className="px-3 py-3">
                      <div className="font-medium text-slate-900">{q.competency}</div>
                      <div className="text-[11px] text-slate-500">{q.component}</div>
                    </td>
                    <td className="px-3 py-3 text-slate-600">{q.level || '—'}</td>
                    <td className="max-w-md px-3 py-3 text-slate-800">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{q.prompt}</span>
                        {q.imageDataUrl && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[#EDF5FC] px-1.5 py-0.5 text-[10px] font-semibold text-[#0A5EB0]">
                            <ImageIcon className="h-2.5 w-2.5" /> Img
                          </span>
                        )}
                        {q.contextGroupId && (
                          <span className="inline-flex items-center gap-0.5 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                            <Layers className="h-2.5 w-2.5" /> 1+3{q.contextGroupTitle ? `: ${q.contextGroupTitle}` : ''}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-center font-mono font-semibold text-[#0A5EB0]">{q.correctOption}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      <button onClick={() => openEditQuestion(q)} className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline">
                        <Edit3 className="h-3.5 w-3.5" /> Editar
                      </button>
                      <button onClick={() => handleDeleteQuestion(q.id)} className="inline-flex items-center gap-1 text-red-700 hover:underline">
                        <Trash2 className="h-3.5 w-3.5" /> Eliminar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== ICFES 1+3 SHARED CONTEXTS TAB ==================== */}
      {!studentReport && !teacherReport && !activeSession && !isStudent && tab === 'contexts' && (
        <div className="space-y-6">
          <form onSubmit={handleSaveBundle} className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Crear bloque modelo ICFES 1+3 (1 estímulo compartido → varias preguntas)
              </h2>
              <p className="text-xs text-slate-500">
                Sube una lectura, gráfica o caso con texto e imágenes opcionales y vincula de 2 a 10 preguntas. Al armar una prueba diagnóstica, estas preguntas siempre permanecen agrupadas junto a su contexto.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <input
                required
                value={ctxTitle}
                onChange={(e) => setCtxTitle(e.target.value)}
                placeholder="Título del estímulo (ej. Gráfica energética Tolima)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2"
              />
              <select
                value={ctxGradeCode}
                onChange={(e) => setCtxGradeCode(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {bootstrap.grades.map((g) => (
                  <option key={g.id} value={g.code}>Grado {g.code}°</option>
                ))}
              </select>
              <select
                value={ctxArea}
                onChange={(e) => setCtxArea(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {ICFES_FUNDAMENTAL_AREAS.map((a) => (
                  <option key={a.name} value={a.name}>{a.name}</option>
                ))}
                <option value="Tecnología e Informática">Tecnología e Informática</option>
              </select>
            </div>

            <textarea
              rows={4}
              value={ctxBodyText}
              onChange={(e) => setCtxBodyText(e.target.value)}
              placeholder="Texto compartido (lectura, enunciado de problema, tabla o situación que responderán todas las preguntas vinculadas)..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />

            {/* Stimulus images */}
            <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC]/50 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#1A2B6D]">
                  Imágenes del estímulo compartido ({ctxImages.length}/6)
                </span>
                {ctxImages.length < 6 && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#084C8F]">
                    <ImageIcon className="h-3.5 w-3.5" /> Agregar imagen
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => void handleContextImageAdd(e.target.files?.[0] ?? null)}
                    />
                  </label>
                )}
              </div>
              {ctxImages.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {ctxImages.map((im) => (
                    <div key={im.id} className="rounded-lg border border-slate-200 bg-white p-2 space-y-2">
                      <img src={im.dataUrl} alt={im.caption || 'Estímulo'} className="mx-auto max-h-36 object-contain rounded" />
                      <input
                        value={im.caption || ''}
                        onChange={(e) =>
                          setCtxImages((prev) =>
                            prev.map((x) => (x.id === im.id ? { ...x, caption: e.target.value } : x))
                          )
                        }
                        placeholder="Pie de imagen (opcional)"
                        className="w-full rounded border border-slate-300 px-2 py-1 text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={() => setCtxImages((prev) => prev.filter((x) => x.id !== im.id))}
                        className="text-[11px] font-medium text-red-700 hover:underline"
                      >
                        Quitar imagen
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Linked questions */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Preguntas vinculadas a este estímulo ({ctxQuestions.length})
                </h3>
                {ctxQuestions.length < 10 && (
                  <button
                    type="button"
                    onClick={() => setCtxQuestions((prev) => [...prev, makeBundleQuestionDraft()])}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-3 py-1.5 text-xs font-medium text-[#0A5EB0]"
                  >
                    <Plus className="h-3.5 w-3.5" /> Añadir pregunta vinculada
                  </button>
                )}
              </div>

              {ctxQuestions.map((bq, idx) => (
                <div key={bq.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#1A2B6D]">Pregunta vinculada #{idx + 1}</span>
                    {ctxQuestions.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setCtxQuestions((prev) => prev.filter((x) => x.id !== bq.id))}
                        className="text-[11px] font-medium text-red-700 hover:underline"
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                  <textarea
                    required
                    rows={2}
                    value={bq.prompt}
                    onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, prompt: e.target.value } : x)))}
                    placeholder="Enunciado de la pregunta..."
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input required value={bq.optionA} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, optionA: e.target.value } : x)))} placeholder="Opción A" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input required value={bq.optionB} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, optionB: e.target.value } : x)))} placeholder="Opción B" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input required value={bq.optionC} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, optionC: e.target.value } : x)))} placeholder="Opción C" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input required value={bq.optionD} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, optionD: e.target.value } : x)))} placeholder="Opción D" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <select
                      value={bq.correctOption}
                      onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, correctOption: e.target.value as 'A' | 'B' | 'C' | 'D' } : x)))}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="A">Correcta: A</option>
                      <option value="B">Correcta: B</option>
                      <option value="C">Correcta: C</option>
                      <option value="D">Correcta: D</option>
                    </select>
                    <input value={bq.competency} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, competency: e.target.value } : x)))} placeholder="Competencia (ej. Interpretación)" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={bq.component} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, component: e.target.value } : x)))} placeholder="Componente o eje" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={bq.dbaText} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, dbaText: e.target.value } : x)))} placeholder="DBA (opcional)" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={bq.evidence} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, evidence: e.target.value } : x)))} placeholder="Evidencia (opcional)" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2" />
                    <input value={bq.explanation} onChange={(e) => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, explanation: e.target.value } : x)))} placeholder="Explicación / retroalimentación (opcional)" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2" />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    {bq.imageDataUrl ? (
                      <div className="flex items-center gap-2">
                        <img src={bq.imageDataUrl} alt={`Pregunta ${idx + 1}`} className="h-12 w-12 rounded border border-slate-200 object-cover bg-white" />
                        <button
                          type="button"
                          onClick={() => setCtxQuestions((prev) => prev.map((x) => (x.id === bq.id ? { ...x, imageDataUrl: '' } : x)))}
                          className="text-[11px] text-red-700 hover:underline"
                        >
                          Quitar imagen
                        </button>
                      </div>
                    ) : (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-[#0A5EB0] hover:underline">
                        <ImageIcon className="h-3.5 w-3.5" /> Imagen opcional para esta pregunta
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          onChange={(e) => void handleBundleQuestionImageUpload(bq.id, e.target.files?.[0] ?? null)}
                        />
                      </label>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingBundle}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-5 py-2.5 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-60"
              >
                <Layers className="h-4 w-4" />
                {savingBundle ? 'Guardando bloque...' : `Guardar estímulo + ${ctxQuestions.length} preguntas`}
              </button>
            </div>
          </form>

          {/* Existing 1+3 Contexts */}
          <div className="space-y-3">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Bloques ICFES 1+3 registrados ({contexts.length})
            </h3>
            {contexts.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                Aún no hay estímulos compartidos ICFES 1+3 creados.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {contexts.map((c) => (
                  <article key={c.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="rounded bg-[#EDF5FC] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0A5EB0]">
                          Grado {c.gradeCode}° · {c.area} · {c.questionCount ?? 0} preguntas
                        </span>
                        <h4 className="mt-1 font-display text-sm font-semibold text-slate-900">{c.title}</h4>
                      </div>
                      {deleteCtxConfirm === c.id ? (
                        <span className="inline-flex items-center gap-1 text-xs">
                          <button onClick={() => handleDeleteContext(c.id)} className="rounded bg-red-600 px-2 py-0.5 text-white font-medium">
                            Sí
                          </button>
                          <button onClick={() => setDeleteCtxConfirm(null)} className="text-slate-500">No</button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setDeleteCtxConfirm(c.id)}
                          className="text-xs font-medium text-red-700 hover:underline"
                        >
                          Eliminar
                        </button>
                      )}
                    </div>
                    {c.bodyText && <p className="line-clamp-3 whitespace-pre-line text-xs text-slate-600">{c.bodyText}</p>}
                    {c.images && c.images.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {c.images.map((im) => (
                          <img key={im.id} src={im.dataUrl} alt={im.caption || c.title} className="h-16 w-16 rounded border border-slate-200 object-cover" />
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== QUESTION CRUD MODAL (14 COLUMNS) ==================== */}
      {showQModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-6 shadow-xl my-8">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-slate-900">
                {editingId ? 'Editar pregunta' : 'Cargar pregunta al banco (14 campos)'}
              </h3>
              <button onClick={() => setShowQModal(false)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <form onSubmit={handleSaveQuestion} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input required value={qForm.gradeCode} onChange={(e) => setQForm({ ...qForm, gradeCode: e.target.value })} placeholder="1. Grado (ej. 7)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.area} onChange={(e) => setQForm({ ...qForm, area: e.target.value })} placeholder="2. Área (ej. Matemáticas)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.dbaText} onChange={(e) => setQForm({ ...qForm, dbaText: e.target.value })} placeholder="3. DBA" className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <input required value={qForm.competency} onChange={(e) => setQForm({ ...qForm, competency: e.target.value })} placeholder="4. Competencia" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.component} onChange={(e) => setQForm({ ...qForm, component: e.target.value })} placeholder="5. Componente o eje" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input value={qForm.level} onChange={(e) => setQForm({ ...qForm, level: e.target.value })} placeholder="6. Nivel (opcional)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.evidence} onChange={(e) => setQForm({ ...qForm, evidence: e.target.value })} placeholder="7. Evidencia" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <textarea value={qForm.context} onChange={(e) => setQForm({ ...qForm, context: e.target.value })} placeholder="8. Contexto (opcional)" rows={2} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <textarea required value={qForm.prompt} onChange={(e) => setQForm({ ...qForm, prompt: e.target.value })} placeholder="9. Pregunta" rows={2} className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2" />
              <div className="sm:col-span-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2">
                {qForm.imageDataUrl ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <img src={qForm.imageDataUrl} alt="Vista previa" className="h-14 w-14 rounded border border-slate-200 bg-white object-cover" />
                      <span className="text-xs font-medium text-emerald-700">Imagen adjunta a la pregunta</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQForm((prev) => ({ ...prev, imageDataUrl: '' }))}
                      className="text-xs font-medium text-red-700 hover:underline"
                    >
                      Quitar imagen
                    </button>
                  </div>
                ) : (
                  <label className="flex cursor-pointer items-center justify-center gap-2 text-xs font-medium text-slate-600 hover:text-[#0A5EB0]">
                    <ImageIcon className="h-4 w-4 text-[#0A5EB0]" />
                    Adjuntar imagen opcional (PNG, JPG, WebP)
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => void handleQuestionImageUpload(e.target.files?.[0] ?? null)}
                    />
                  </label>
                )}
              </div>
              <input required value={qForm.optionA} onChange={(e) => setQForm({ ...qForm, optionA: e.target.value })} placeholder="10. Opción A" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.optionB} onChange={(e) => setQForm({ ...qForm, optionB: e.target.value })} placeholder="11. Opción B" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.optionC} onChange={(e) => setQForm({ ...qForm, optionC: e.target.value })} placeholder="12. Opción C" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={qForm.optionD} onChange={(e) => setQForm({ ...qForm, optionD: e.target.value })} placeholder="13. Opción D" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <select value={qForm.correctOption} onChange={(e) => setQForm({ ...qForm, correctOption: e.target.value as 'A' | 'B' | 'C' | 'D' })} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2">
                <option value="A">14. Respuesta correcta: A</option>
                <option value="B">14. Respuesta correcta: B</option>
                <option value="C">14. Respuesta correcta: C</option>
                <option value="D">14. Respuesta correcta: D</option>
              </select>
              <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
                <button type="button" onClick={() => setShowQModal(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancelar</button>
                <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">Guardar pregunta</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
