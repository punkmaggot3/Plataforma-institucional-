import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Flag,
  Image as ImageIcon,
  Play,
  Plus,
  Radio,
  Target,
  Trash2,
  Trophy,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { compressImageFileToDataUrl } from '../lib/media.ts';
import { normalizeRole } from '../shared/grading.ts';
import { computeQuizPointsPerQuestion, type ImprovementPlanItem } from '../shared/icfes.ts';
import type { AcademicBootstrap, AppUser } from '../types.ts';

interface QuizSnapshot {
  session: {
    id: number;
    roomCode: string;
    assignmentId: number;
    periodId: number;
    title: string;
    status: 'LOBBY' | 'QUESTION' | 'REVEAL' | 'FINISHED';
    currentQuestionIndex: number;
    totalQuestions: number;
    maxScore: number;
    pointsPerQuestion: number;
    defaultTimeLimitSeconds: number;
    questionStartedAt: string | null;
    pushedActivityId: number | null;
  };
  currentQuestion: {
    id: number;
    questionIndex: number;
    prompt: string;
    optionA: string;
    optionB: string;
    optionC: string;
    optionD: string;
    timeLimitSeconds: number;
    points: number;
    area: string;
    competency: string;
    correctOption?: string;
    explanation?: string;
    imageDataUrl?: string;
  } | null;
  currentAnsweredCount: number;
  leaderboard: Array<{
    rank: number;
    id: number;
    displayName: string;
    totalScore: number;
    correctCount: number;
    grade5: number;
    lastQuestionPoints?: number | null;
    lastQuestionCorrect?: boolean | null;
    lastResponseSec?: number | null;
  }>;
  questionSummary: Array<{
    questionId: number;
    questionIndex: number;
    prompt: string;
    area: string;
    competency: string;
    correctOption?: string;
    totalResponses: number;
    correctCount: number;
    accuracyPct: number;
    counts: { A: number; B: number; C: number; D: number };
  }>;
}

interface SessionListItem {
  id: number;
  roomCode: string;
  title: string;
  status: string;
  courseCode: string;
  subjectName: string;
  area: string;
  totalQuestions: number;
  maxScore: number;
  pointsPerQuestion: number;
}

interface AreaBankQuestion {
  id: number;
  gradeCode: string;
  area: string;
  competency: string;
  component: string;
  prompt: string;
  correctOption: 'A' | 'B' | 'C' | 'D';
  timeLimitSeconds: number;
  imageDataUrl?: string;
}

interface CustomQuestionDraft {
  id: string;
  prompt: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctOption: 'A' | 'B' | 'C' | 'D';
  competency: string;
  explanation: string;
  timeLimitSeconds: number;
  imageDataUrl: string;
  saveToBank: boolean;
}

interface QuizReportStudent {
  scope: 'ESTUDIANTE';
  session: {
    roomCode: string;
    title: string;
    totalQuestions: number;
    maxScore: number;
    pointsPerQuestion: number;
  };
  myResult: {
    displayName: string;
    correctCount: number;
    totalQuestions: number;
    grade5: number;
    totalSpeedScore?: number;
    rank?: number;
  };
  details: Array<{
    questionIndex: number;
    area: string;
    competency: string;
    prompt: string;
    imageDataUrl?: string;
    optionA: string;
    optionB: string;
    optionC: string;
    optionD: string;
    selectedOption: string;
    correctOption: string;
    isCorrect: boolean;
    explanation: string;
    pointsEarned: number;
  }>;
  improvementPlan: ImprovementPlanItem[];
}

interface QuizReportTeacher {
  scope: 'DOCENTE';
  session: {
    roomCode: string;
    title: string;
    totalQuestions: number;
    maxScore: number;
    pointsPerQuestion: number;
    pushedActivityId: number | null;
  };
  summary: {
    participantsCount: number;
    avgGrade5: number;
    passCount: number;
    failCount: number;
  };
  questionStats: Array<{
    questionIndex: number;
    source: 'BANK' | 'CUSTOM';
    area: string;
    competency: string;
    prompt: string;
    correctOption: string;
    totalResponses: number;
    correctCount: number;
    accuracyPct: number;
    counts: { A: number; B: number; C: number; D: number };
  }>;
  students: Array<{
    participantId: number;
    displayName: string;
    correctCount: number;
    totalQuestions: number;
    grade5: number;
    totalSpeedScore?: number;
    avgResponseSec: number;
    missedTopics: string[];
  }>;
  improvementPlan: ImprovementPlanItem[];
}

type QuizReport = QuizReportStudent | QuizReportTeacher;

const EMPTY_CUSTOM = {
  prompt: '',
  optionA: '',
  optionB: '',
  optionC: '',
  optionD: '',
  correctOption: 'A' as 'A' | 'B' | 'C' | 'D',
  competency: '',
  explanation: '',
  timeLimitSeconds: 25,
  imageDataUrl: '',
  saveToBank: false,
};

function priorityClasses(p: 'ALTA' | 'MEDIA' | 'REFUERZO'): string {
  if (p === 'ALTA') return 'border-red-200 bg-red-50 text-red-800';
  if (p === 'MEDIA') return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-sky-200 bg-sky-50 text-[#0A5EB0]';
}

export function LiveQuizView({
  bootstrap,
  user,
  selectedAssignmentId,
  selectedPeriodId,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  selectedAssignmentId: number;
  selectedPeriodId: number;
}) {
  const role = normalizeRole(user.role);
  const isHostCapable = role === 'RECTOR' || role === 'DOCENTE';

  // Filter assignments strictly to teacher's own assignments for DOCENTE
  const availableAssignments = useMemo(() => {
    const active = bootstrap.teacherAssignments.filter((a) => a.active);
    const scoped = role === 'DOCENTE' ? active.filter((a) => a.teacherUserId === user.id) : active;
    return scoped.map((a) => {
      const course = bootstrap.courses.find((c) => c.id === a.courseId);
      const grade = course ? bootstrap.grades.find((g) => g.id === course.gradeId) : null;
      const subject = bootstrap.subjects.find((s) => s.id === a.subjectId);
      return {
        id: a.id,
        courseCode: course?.code ?? '—',
        gradeCode: grade?.code ?? '—',
        subjectName: subject?.name ?? 'Materia',
        subjectArea: subject?.area ?? '',
      };
    });
  }, [bootstrap, role, user.id]);

  const [assignmentId, setAssignmentId] = useState<number>(() => {
    if (availableAssignments.some((a) => a.id === selectedAssignmentId)) return selectedAssignmentId;
    return availableAssignments[0]?.id ?? 0;
  });

  useEffect(() => {
    if (
      availableAssignments.length > 0 &&
      !availableAssignments.some((a) => a.id === assignmentId)
    ) {
      setAssignmentId(availableAssignments[0].id);
    }
  }, [availableAssignments, assignmentId]);

  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [bankMeta, setBankMeta] = useState<{
    courseCode: string;
    gradeCode: string;
    subjectName: string;
    area: string;
  } | null>(null);
  const [areaQuestions, setAreaQuestions] = useState<AreaBankQuestion[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);

  const [selectedQIds, setSelectedQIds] = useState<number[]>([]);
  const [customQuestions, setCustomQuestions] = useState<CustomQuestionDraft[]>([]);
  const [customForm, setCustomForm] = useState(EMPTY_CUSTOM);
  const [builderTab, setBuilderTab] = useState<'bank' | 'custom'>('bank');

  const [quizTitle, setQuizTitle] = useState('');
  const [defaultTimeSec, setDefaultTimeSec] = useState<number>(25);

  const [activeRoomCode, setActiveRoomCode] = useState('');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [alias, setAlias] = useState(user.fullName);
  const [participantId, setParticipantId] = useState<number | null>(null);
  const [isHostMode, setIsHostMode] = useState(false);

  const [snapshot, setSnapshot] = useState<QuizSnapshot | null>(null);
  const [answeredQIndex, setAnsweredQIndex] = useState<number | null>(null);
  const [answerAck, setAnswerAck] = useState<{
    isCorrect: boolean;
    pointsAwarded: number;
    speedPoints?: number;
    responseSec?: number;
  } | null>(null);
  const [report, setReport] = useState<QuizReport | null>(null);

  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [remainingSec, setRemainingSec] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  const loadSessions = useCallback(async () => {
    const sRes = await authFetch('/api/quiz/sessions');
    if (sRes.ok) setSessions(await sRes.json());
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Load ONLY questions for the selected course's grade & assigned subject area
  const loadBankForAssignment = useCallback(async (asgId: number) => {
    if (!isHostCapable || !asgId) return;
    setLoadingBank(true);
    setSelectedQIds([]);
    try {
      const res = await authFetch(`/api/quiz/bank-for-assignment/${asgId}`);
      if (res.ok) {
        const json = await res.json();
        setBankMeta(json.assignment);
        setAreaQuestions(json.questions || []);
        setQuizTitle((prev) =>
          prev.trim()
            ? prev
            : `Quiz en vivo: ${json.assignment.subjectName} (${json.assignment.courseCode})`
        );
      } else {
        setAreaQuestions([]);
        setBankMeta(null);
      }
    } catch {
      setAreaQuestions([]);
    } finally {
      setLoadingBank(false);
    }
  }, [isHostCapable]);

  useEffect(() => {
    if (isHostCapable && assignmentId) {
      void loadBankForAssignment(assignmentId);
    }
  }, [isHostCapable, assignmentId, loadBankForAssignment]);

  // Connect real WebSocket when entering a room
  useEffect(() => {
    if (!activeRoomCode) return;
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${window.location.host}/ws/quiz`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'room:join',
          roomCode: activeRoomCode,
          role: isHostMode ? 'HOST' : 'PLAYER',
          participantId: participantId ?? undefined,
          displayName: alias,
        })
      );
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        if (parsed.type === 'room:state') {
          setSnapshot(parsed.payload);
        } else if (parsed.type === 'room:answer_ack') {
          setAnswerAck(parsed.payload);
        } else if (parsed.type === 'room:error') {
          setErr(parsed.error || 'Error en sala en vivo.');
        }
      } catch {
        // ignore malformed message
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [activeRoomCode, isHostMode, participantId, alias]);

  // Reset answer acknowledgment whenever moving to a new question
  const currentQIdx = snapshot?.currentQuestion?.questionIndex ?? null;
  useEffect(() => {
    if (currentQIdx !== null && answeredQIndex !== currentQIdx) {
      setAnswerAck(null);
    }
  }, [currentQIdx, answeredQIndex]);

  // Countdown clock synced to server timestamp (per-question limit)
  useEffect(() => {
    if (!snapshot?.currentQuestion || snapshot.session.status !== 'QUESTION' || !snapshot.session.questionStartedAt) {
      setRemainingSec(null);
      return;
    }
    const startMs = new Date(snapshot.session.questionStartedAt).getTime();
    const limit = snapshot.currentQuestion.timeLimitSeconds;
    const tick = () => {
      const elapsed = Math.floor((Date.now() - startMs) / 1000);
      setRemainingSec(Math.max(0, limit - elapsed));
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [snapshot?.currentQuestion, snapshot?.session.status, snapshot?.session.questionStartedAt]);

  const totalDraftQuestions = selectedQIds.length + customQuestions.length;
  const previewPointsPerQ = totalDraftQuestions > 0 ? computeQuizPointsPerQuestion(totalDraftQuestions, 5.0) : 0;

  const handleAddCustomQuestion = () => {
    setErr('');
    if (
      customForm.prompt.trim().length < 5 ||
      !customForm.optionA.trim() ||
      !customForm.optionB.trim() ||
      !customForm.optionC.trim() ||
      !customForm.optionD.trim()
    ) {
      setErr('Completa el enunciado (mínimo 5 caracteres) y las cuatro opciones A–D.');
      return;
    }
    setCustomQuestions((prev) => [
      ...prev,
      {
        id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        prompt: customForm.prompt.trim(),
        optionA: customForm.optionA.trim(),
        optionB: customForm.optionB.trim(),
        optionC: customForm.optionC.trim(),
        optionD: customForm.optionD.trim(),
        correctOption: customForm.correctOption,
        competency: customForm.competency.trim() || 'Comprensión del tema',
        explanation: customForm.explanation.trim(),
        timeLimitSeconds: Math.max(5, Math.min(180, Number(customForm.timeLimitSeconds) || defaultTimeSec)),
        imageDataUrl: customForm.imageDataUrl || '',
        saveToBank: customForm.saveToBank,
      },
    ]);
    setCustomForm({ ...EMPTY_CUSTOM, timeLimitSeconds: defaultTimeSec });
    setMsg('Pregunta propia añadida al quiz.');
  };

  const handleCustomImageUpload = async (file: File | null) => {
    if (!file) return;
    setErr('');
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 1200, 0.82);
      setCustomForm((prev) => ({ ...prev, imageDataUrl: dataUrl }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Imagen no válida.');
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!assignmentId) {
      setErr('Selecciona un curso y materia asignada.');
      return;
    }
    if (totalDraftQuestions === 0) {
      setErr('Selecciona preguntas del área o agrega al menos una pregunta desde cero.');
      return;
    }
    const res = await authFetch('/api/quiz/sessions', {
      method: 'POST',
      body: JSON.stringify({
        assignmentId,
        periodId: selectedPeriodId || bootstrap.periods[0]?.id,
        title: quizTitle.trim() || `Quiz en vivo ${bankMeta?.subjectName ?? ''}`,
        defaultTimeLimitSeconds: Math.max(5, Math.min(180, Number(defaultTimeSec) || 25)),
        questionIds: selectedQIds,
        customQuestions: customQuestions.map(({ id: _omit, ...rest }) => rest),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErr(json.error || 'No se pudo crear la sala.');
      return;
    }
    setIsHostMode(true);
    setReport(null);
    setCustomQuestions([]);
    setSelectedQIds([]);
    setActiveRoomCode(json.roomCode);
    await loadSessions();
  };

  const handleJoinRoom = async (codeRaw: string) => {
    const code = codeRaw.toUpperCase().trim();
    if (!code) return;
    setErr('');
    setMsg('');
    setReport(null);
    const res = await authFetch(`/api/quiz/sessions/${code}/join`, {
      method: 'POST',
      body: JSON.stringify({ displayName: alias }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErr(json.error || 'Código de sala inválido.');
      return;
    }
    setParticipantId(json.participant.id);
    setIsHostMode(false);
    setSnapshot(json.snapshot);
    setActiveRoomCode(code);
    setAnsweredQIndex(null);
    setAnswerAck(null);
  };

  const handleHostControl = async (action: 'start' | 'reveal' | 'next' | 'finish') => {
    if (!activeRoomCode) return;
    const res = await authFetch(`/api/quiz/sessions/${activeRoomCode}/control`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    if (!res.ok) {
      setErr((await res.json()).error || 'Error controlando la sala.');
      return;
    }
    setSnapshot(await res.json());
  };

  const handleAnswer = (opt: 'A' | 'B' | 'C' | 'D') => {
    if (!snapshot?.currentQuestion || !participantId || !wsRef.current) return;
    const qIndex = snapshot.currentQuestion.questionIndex;
    if (answeredQIndex === qIndex) return;
    setAnsweredQIndex(qIndex);
    wsRef.current.send(
      JSON.stringify({
        type: 'room:answer',
        roomCode: activeRoomCode,
        participantId,
        questionId: snapshot.currentQuestion.id,
        questionIndex: qIndex,
        selectedOption: opt,
      })
    );
  };

  const handlePushToProcedural = async () => {
    if (!activeRoomCode) return;
    const res = await authFetch(`/api/quiz/sessions/${activeRoomCode}/push-procedural`, {
      method: 'POST',
      body: JSON.stringify({ weightPercent: 15 }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'No se pudo exportar a la planilla.');
      return;
    }
    setMsg(`Resultados guardados en la planilla procedimental (${data.pushedCount} estudiantes, nota exacta sobre 5.0).`);
    // Refresh room snapshot so pushedActivityId updates
    const sRes = await authFetch(`/api/quiz/sessions/${activeRoomCode}`);
    if (sRes.ok) setSnapshot(await sRes.json());
  };

  const openReport = async (roomCode: string) => {
    setErr('');
    setMsg('');
    const res = await authFetch(`/api/quiz/sessions/${roomCode}/report`);
    const json = await res.json();
    if (!res.ok) {
      setErr(json.error || 'No se pudo cargar el informe del quiz.');
      return;
    }
    setReport(json);
  };

  const toggleQ = (id: number) => {
    setSelectedQIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs text-slate-500">
            Por curso y materia asignada · Tiempo por pregunta · Nota máxima 5.0 dividida equitativamente por pregunta
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-slate-900">
            Quiz en vivo tipo Kahoot
          </h1>
        </div>
        {(activeRoomCode || report) && (
          <button
            onClick={() => {
              if (report) {
                setReport(null);
                return;
              }
              setActiveRoomCode('');
              setSnapshot(null);
              setIsHostMode(false);
              setAnswerAck(null);
              setAnsweredQIndex(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {report ? 'Volver a la sala' : 'Salir de sala'}
          </button>
        )}
      </div>

      {err && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          <span>{err}</span>
          <button onClick={() => setErr('')}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {msg && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <span>{msg}</span>
          <button onClick={() => setMsg('')}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* ==================== POST-QUIZ FEEDBACK & REPORT VIEW ==================== */}
      {report ? (
        report.scope === 'ESTUDIANTE' ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="border-b border-slate-200 pb-4">
              <p className="text-xs font-medium text-[#0A5EB0]">
                Retroalimentación y plan de mejoramiento · Sala {report.session.roomCode}
              </p>
              <h2 className="mt-0.5 font-display text-xl font-semibold text-slate-900">
                {report.session.title}
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] p-4">
                <div className="text-xs font-medium text-[#1A2B6D]">Tu nota académica</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-3xl font-bold text-[#0A5EB0]">
                    {report.myResult.grade5.toFixed(2)}
                  </span>
                  <span className="font-mono text-sm text-slate-600">/ {report.session.maxScore.toFixed(1)}</span>
                </div>
                <div className="mt-1 text-[10px] text-slate-600">
                  ({report.myResult.correctCount} / {report.myResult.totalQuestions} × 5.0)
                </div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4">
                <div className="text-xs font-medium text-amber-900">Ranking premiación</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-3xl font-bold text-amber-700">
                    {report.myResult.rank ? `#${report.myResult.rank}` : '—'}
                  </span>
                  <span className="font-mono text-xs text-amber-800">
                    {report.myResult.totalSpeedScore ?? 0} pts
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-amber-800">Solo para premiar (100–50 pts/preg.)</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Aciertos</div>
                <div className="mt-1 font-mono text-3xl font-bold text-slate-900">
                  {report.myResult.correctCount}
                  <span className="text-sm font-normal text-slate-500"> / {report.myResult.totalQuestions}</span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Valor por pregunta</div>
                <div className="mt-1 font-mono text-3xl font-bold text-slate-900">
                  {report.session.pointsPerQuestion.toFixed(2)}
                  <span className="text-sm font-normal text-slate-500"> pts</span>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-[#0A5EB0]" />
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Plan de mejoramiento personalizado
                </h3>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {report.improvementPlan.map((item, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/50 p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">{item.competency}</span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${priorityClasses(item.priority)}`}>
                        {item.priority}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600">{item.diagnosis}</p>
                    <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-700">
                      {item.actions.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Retroalimentación por pregunta
              </h3>
              {report.details.map((d, idx) => (
                <div
                  key={d.questionIndex}
                  className={`rounded-lg border p-4 space-y-2 ${d.isCorrect ? 'border-emerald-200 bg-emerald-50/30' : 'border-red-200 bg-red-50/30'}`}
                >
                  <div className="flex items-start justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700">
                      {idx + 1}. {d.competency}
                    </span>
                    {d.isCorrect ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> +{d.pointsEarned.toFixed(2)} pts
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                        <XCircle className="h-3.5 w-3.5" /> Correcta: {d.correctOption} (Marcaste: {d.selectedOption || '—'})
                      </span>
                    )}
                  </div>
                  {d.imageDataUrl && (
                    <img
                      src={d.imageDataUrl}
                      alt={`Imagen pregunta ${idx + 1}`}
                      className="max-h-56 rounded-lg border border-slate-200 bg-white object-contain p-1"
                    />
                  )}
                  <p className="text-xs font-medium text-slate-900">{d.prompt}</p>
                  <p className="rounded border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-700">
                    <strong>Explicación:</strong> {d.explanation}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* TEACHER DIAGNOSTIC REPORT */
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="border-b border-slate-200 pb-4">
              <p className="text-xs font-medium text-[#0A5EB0]">
                Informe diagnóstico docente · Sala {report.session.roomCode}
              </p>
              <h2 className="mt-0.5 font-display text-xl font-semibold text-slate-900">
                {report.session.title}
              </h2>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] p-4">
                <div className="text-xs font-medium text-[#1A2B6D]">Promedio del curso</div>
                <div className="mt-1 font-mono text-2xl font-bold text-[#0A5EB0]">
                  {report.summary.avgGrade5.toFixed(2)}
                  <span className="text-xs font-normal text-slate-500"> / 5.0</span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Valor por pregunta</div>
                <div className="mt-1 font-mono text-2xl font-bold text-slate-900">
                  {report.session.pointsPerQuestion.toFixed(2)}
                  <span className="text-xs font-normal text-slate-500"> pts ({report.session.totalQuestions} preg.)</span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Aprobaron (≥ 3.0)</div>
                <div className="mt-1 font-mono text-2xl font-bold text-emerald-700">
                  {report.summary.passCount}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="text-xs font-medium text-slate-600">Requieren refuerzo (&lt; 3.0)</div>
                <div className="mt-1 font-mono text-2xl font-bold text-red-700">
                  {report.summary.failCount}
                </div>
              </div>
            </div>

            {/* Improvement Plan */}
            <div className="space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Plan de mejoramiento grupal sugerido
              </h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {report.improvementPlan.map((item, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/50 p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">{item.competency}</span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${priorityClasses(item.priority)}`}>
                        {item.priority}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600">{item.diagnosis}</p>
                    <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-700">
                      {item.actions.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>

            {/* Weakest Questions Table */}
            <div className="space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Desempeño por pregunta (de mayor a menor dificultad)
              </h3>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Origen</th>
                      <th className="px-3 py-2.5">Pregunta / Competencia</th>
                      <th className="px-3 py-2.5 text-center">Acierto</th>
                      <th className="px-3 py-2.5 text-center">Clave</th>
                      <th className="px-3 py-2.5 text-center">A / B / C / D</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.questionStats.map((qs) => (
                      <tr key={qs.questionIndex}>
                        <td className="px-3 py-2.5 text-[11px] text-slate-500">
                          {qs.source === 'CUSTOM' ? 'Propia' : 'Banco'}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900">{qs.prompt}</div>
                          <div className="text-[11px] text-slate-500">{qs.competency}</div>
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono">
                          <span className={qs.accuracyPct < 50 ? 'font-bold text-red-700' : qs.accuracyPct < 75 ? 'text-amber-700' : 'text-emerald-700'}>
                            {qs.accuracyPct}%
                          </span>
                          <div className="text-[10px] text-slate-500">{qs.correctCount}/{qs.totalResponses}</div>
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono font-semibold text-[#0A5EB0]">{qs.correctOption}</td>
                        <td className="px-3 py-2.5 text-center font-mono text-[11px] text-slate-600">
                          {qs.counts.A} / {qs.counts.B} / {qs.counts.C} / {qs.counts.D}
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
                Calificaciones por estudiante ({report.students.length})
              </h3>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">Estudiante</th>
                      <th className="px-3 py-2.5 text-center">Aciertos</th>
                      <th className="px-3 py-2.5 text-center">Pts velocidad</th>
                      <th className="px-3 py-2.5 text-center">Nota / 5.0</th>
                      <th className="px-3 py-2.5 text-center">Tiempo prom.</th>
                      <th className="px-3 py-2.5">Temas a reforzar</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.students.map((st) => (
                      <tr key={st.participantId}>
                        <td className="px-3 py-2.5 font-medium text-slate-900">{st.displayName}</td>
                        <td className="px-3 py-2.5 text-center font-mono">
                          {st.correctCount}/{st.totalQuestions}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono font-semibold text-amber-700">
                          {st.totalSpeedScore ?? 0}
                        </td>
                        <td className={`px-3 py-2.5 text-center font-mono font-bold ${st.grade5 >= 3.0 ? 'text-emerald-700' : 'text-red-700'}`}>
                          {st.grade5.toFixed(2)}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono text-slate-600">{st.avgResponseSec}s</td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-600">
                          {st.missedTopics.length > 0 ? st.missedTopics.join(', ') : 'Dominio completo'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )
      ) : !activeRoomCode ? (
        /* ==================== LOBBY / BUILDER ==================== */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Join room panel */}
          <div className={`space-y-4 rounded-lg border border-slate-200 bg-white p-6 ${isHostCapable ? 'lg:col-span-5' : 'lg:col-span-12 max-w-2xl'}`}>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Unirse a una sala en vivo
            </h2>
            <p className="text-xs text-slate-600">
              Ingresa el código de 6 caracteres proyectado por tu docente.
            </p>
            <div>
              <label className="text-xs font-medium text-slate-700">Nombre en pantalla</label>
              <input
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <input
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                placeholder="Ej. GM703A"
                maxLength={6}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-base uppercase tracking-widest"
              />
              <button
                onClick={() => handleJoinRoom(joinCodeInput)}
                className="whitespace-nowrap rounded-lg bg-[#0A5EB0] px-5 py-2 text-sm font-medium text-white hover:bg-[#084C8F]"
              >
                Entrar
              </button>
            </div>

            {sessions.length > 0 && (
              <div className="border-t border-slate-100 pt-4">
                <div className="mb-2 text-xs font-medium text-slate-500">Salas recientes</div>
                <div className="divide-y divide-slate-100">
                  {sessions.slice(0, 8).map((s) => (
                    <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{s.roomCode}</span>
                        <span className="mx-1.5 text-slate-300">·</span>
                        <span className="font-medium text-slate-800">{s.title}</span>
                        <div className="text-[11px] text-slate-500">
                          {s.courseCode} · {s.subjectName} · {s.totalQuestions} preg. ({s.pointsPerQuestion.toFixed(2)} pts c/u)
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {s.status === 'FINISHED' && (
                          <button
                            onClick={() => openReport(s.roomCode)}
                            className="inline-flex items-center gap-1 font-medium text-[#0A5EB0] hover:underline"
                          >
                            <BarChart3 className="h-3.5 w-3.5" /> Informe
                          </button>
                        )}
                        {isHostCapable && (
                          <button
                            onClick={() => {
                              setIsHostMode(true);
                              setActiveRoomCode(s.roomCode);
                            }}
                            className="font-medium text-[#0A5EB0] hover:underline"
                          >
                            Proyectar
                          </button>
                        )}
                        {s.status !== 'FINISHED' && (
                          <button
                            onClick={() => handleJoinRoom(s.roomCode)}
                            className="font-medium text-slate-600 hover:underline"
                          >
                            Unirse
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Host Create Room Builder (scoped to course & assigned subject!) */}
          {isHostCapable && (
            <form onSubmit={handleCreateRoom} className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    Crear quiz tipo Kahoot (Docente)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Elige tu curso y materia asignada. Solo se muestran preguntas del banco de esa área y grado, o puedes crearlas desde cero.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="text-[11px] font-medium text-slate-700">Curso y materia asignada</label>
                  <select
                    value={assignmentId}
                    onChange={(e) => {
                      setAssignmentId(Number(e.target.value));
                      setQuizTitle('');
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    {availableAssignments.map((a) => (
                      <option key={a.id} value={a.id}>
                        Curso {a.courseCode} (Grado {a.gradeCode}°) — {a.subjectName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-700">Tiempo por pregunta (seg.)</label>
                  <input
                    type="number"
                    min={5}
                    max={180}
                    value={defaultTimeSec}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setDefaultTimeSec(val);
                      setCustomForm((prev) => ({ ...prev, timeLimitSeconds: val }));
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-medium text-slate-700">Título del quiz</label>
                <input
                  required
                  value={quizTitle}
                  onChange={(e) => setQuizTitle(e.target.value)}
                  placeholder="Ej. Repaso rápido: Ecuaciones lineales"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              {/* Live 5.0 / N scoring summary */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-4 py-2.5 text-xs">
                <div className="text-[#1A2B6D]">
                  Área filtrada: <strong>{bankMeta?.area || '—'}</strong> · Grado <strong>{bankMeta?.gradeCode || '—'}°</strong>
                </div>
                <div className="font-mono font-semibold text-[#0A5EB0]">
                  {totalDraftQuestions} preg. · Nota máx. 5.0 ·{' '}
                  {totalDraftQuestions > 0 ? `${previewPointsPerQ.toFixed(2)} pts/preg.` : 'Agrega preguntas'}
                </div>
              </div>

              {/* Builder Source Tabs */}
              <div className="flex gap-2 border-b border-slate-200 pb-2">
                <button
                  type="button"
                  onClick={() => setBuilderTab('bank')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${builderTab === 'bank' ? 'bg-[#0A5EB0] text-white' : 'bg-slate-100 text-slate-700'}`}
                >
                  Banco del área ({selectedQIds.length}/{areaQuestions.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBuilderTab('custom')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${builderTab === 'custom' ? 'bg-[#0A5EB0] text-white' : 'bg-slate-100 text-slate-700'}`}
                >
                  Preguntas desde cero ({customQuestions.length})
                </button>
              </div>

              {builderTab === 'bank' ? (
                <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                  {loadingBank ? (
                    <div className="p-5 text-center text-xs text-slate-500">Cargando preguntas del área...</div>
                  ) : areaQuestions.length === 0 ? (
                    <div className="p-5 text-center text-xs text-slate-500 space-y-2">
                      <p>No hay preguntas registradas en el banco para esta materia y grado.</p>
                      <button
                        type="button"
                        onClick={() => setBuilderTab('custom')}
                        className="font-medium text-[#0A5EB0] hover:underline"
                      >
                        Crear preguntas desde cero ahora
                      </button>
                    </div>
                  ) : (
                    areaQuestions.map((q) => (
                      <label key={q.id} className="flex cursor-pointer items-start gap-2.5 p-3 hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={selectedQIds.includes(q.id)}
                          onChange={() => toggleQ(q.id)}
                          className="mt-0.5 accent-[#0A5EB0]"
                        />
                        <div className="text-xs flex-1">
                          <div className="flex items-center gap-2 font-medium text-slate-900">
                            <span>{q.prompt}</span>
                            {q.imageDataUrl && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[#EDF5FC] px-1.5 py-0.5 text-[10px] font-semibold text-[#0A5EB0]">
                                <ImageIcon className="h-2.5 w-2.5" /> Img
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {q.area} · {q.competency} · Clave: <span className="font-mono font-semibold">{q.correctOption}</span>
                          </div>
                        </div>
                      </label>
                    ))
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                    <textarea
                      value={customForm.prompt}
                      onChange={(e) => setCustomForm({ ...customForm, prompt: e.target.value })}
                      placeholder="Escribe la pregunta..."
                      rows={2}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                    />
                    <input value={customForm.optionA} onChange={(e) => setCustomForm({ ...customForm, optionA: e.target.value })} placeholder="Opción A" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={customForm.optionB} onChange={(e) => setCustomForm({ ...customForm, optionB: e.target.value })} placeholder="Opción B" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={customForm.optionC} onChange={(e) => setCustomForm({ ...customForm, optionC: e.target.value })} placeholder="Opción C" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={customForm.optionD} onChange={(e) => setCustomForm({ ...customForm, optionD: e.target.value })} placeholder="Opción D" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <select
                      value={customForm.correctOption}
                      onChange={(e) => setCustomForm({ ...customForm, correctOption: e.target.value as 'A' | 'B' | 'C' | 'D' })}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="A">Correcta: A</option>
                      <option value="B">Correcta: B</option>
                      <option value="C">Correcta: C</option>
                      <option value="D">Correcta: D</option>
                    </select>
                    <input
                      type="number"
                      min={5}
                      max={180}
                      value={customForm.timeLimitSeconds}
                      onChange={(e) => setCustomForm({ ...customForm, timeLimitSeconds: Number(e.target.value) })}
                      placeholder="Segundos"
                      title="Tiempo límite individual para esta pregunta"
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input value={customForm.competency} onChange={(e) => setCustomForm({ ...customForm, competency: e.target.value })} placeholder="Tema o competencia (opcional)" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2" />
                    <input value={customForm.explanation} onChange={(e) => setCustomForm({ ...customForm, explanation: e.target.value })} placeholder="Retroalimentación / explicación (opcional)" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2" />
                    <div className="sm:col-span-2 rounded border border-dashed border-slate-300 bg-white px-3 py-2">
                      {customForm.imageDataUrl ? (
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <img src={customForm.imageDataUrl} alt="Vista previa" className="h-12 w-12 rounded border border-slate-200 object-cover" />
                            <span className="text-[11px] font-medium text-emerald-700">Imagen cargada correctamente</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setCustomForm((prev) => ({ ...prev, imageDataUrl: '' }))}
                            className="text-[11px] font-medium text-red-700 hover:underline"
                          >
                            Quitar
                          </button>
                        </div>
                      ) : (
                        <label className="flex cursor-pointer items-center justify-center gap-2 text-[11px] font-medium text-slate-600 hover:text-[#0A5EB0]">
                          <ImageIcon className="h-3.5 w-3.5 text-[#0A5EB0]" />
                          Adjuntar imagen opcional a la pregunta (PNG, JPG, WebP)
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            className="hidden"
                            onChange={(e) => void handleCustomImageUpload(e.target.files?.[0] ?? null)}
                          />
                        </label>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 pt-1">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-700">
                        <input
                          type="checkbox"
                          checked={customForm.saveToBank}
                          onChange={(e) => setCustomForm({ ...customForm, saveToBank: e.target.checked })}
                          className="accent-[#0A5EB0]"
                        />
                        Guardar también en el banco del área
                      </label>
                      <button
                        type="button"
                        onClick={handleAddCustomQuestion}
                        className="inline-flex items-center gap-1 rounded bg-[#1A2B6D] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#142258]"
                      >
                        <Plus className="h-3.5 w-3.5" /> Añadir pregunta
                      </button>
                    </div>
                  </div>

                  {customQuestions.length > 0 && (
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 max-h-40 overflow-y-auto">
                      {customQuestions.map((cq, idx) => (
                        <div key={cq.id} className="flex items-start justify-between gap-2 px-3 py-2 text-xs">
                          <div>
                            <div className="flex items-center gap-1.5 font-medium text-slate-900">
                              <span>{idx + 1}. {cq.prompt}</span>
                              {cq.imageDataUrl && <ImageIcon className="h-3 w-3 text-[#0A5EB0]" />}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Clave: <span className="font-mono font-semibold">{cq.correctOption}</span> · {cq.timeLimitSeconds}s
                              {cq.saveToBank ? ' · Se guardará en el banco' : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setCustomQuestions((prev) => prev.filter((x) => x.id !== cq.id))}
                            className="text-red-700 hover:text-red-900"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={totalDraftQuestions === 0}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0A5EB0] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
              >
                <Radio className="h-4 w-4" />
                Abrir sala en tiempo real ({totalDraftQuestions} preguntas · {totalDraftQuestions > 0 ? `${previewPointsPerQ.toFixed(2)} pts c/u` : '5.0 máx.'})
              </button>
            </form>
          )}
        </div>
      ) : snapshot ? (
        /* ==================== ACTIVE ROOM STAGE ==================== */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            <div className="rounded-lg border border-slate-200 bg-white p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <div className="text-xs text-slate-500">
                    Código de sala · {snapshot.session.status} · {snapshot.session.pointsPerQuestion.toFixed(2)} pts/preg. (máx. {snapshot.session.maxScore.toFixed(1)})
                  </div>
                  <div className="font-mono text-3xl font-bold tracking-[0.18em] text-[#0A5EB0]">
                    {snapshot.session.roomCode}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs text-slate-500">{snapshot.session.title}</div>
                  {remainingSec !== null && (
                    <div className={`inline-flex items-center gap-1 font-mono text-2xl font-bold tabular-nums ${remainingSec <= 5 ? 'text-red-600' : 'text-slate-900'}`}>
                      <Clock className="h-5 w-5" />
                      {remainingSec}s
                    </div>
                  )}
                </div>
              </div>

              {snapshot.session.status === 'LOBBY' && (
                <div className="py-12 text-center">
                  <div className="font-display text-xl font-semibold text-slate-900">
                    Esperando estudiantes en la sala
                  </div>
                  <p className="mt-1 text-sm text-slate-600">
                    {snapshot.leaderboard.length} participantes conectados · {snapshot.session.totalQuestions} preguntas ({snapshot.session.pointsPerQuestion.toFixed(2)} pts c/u sobre 5.0). Comparte el código{' '}
                    <span className="font-mono font-semibold">{snapshot.session.roomCode}</span>.
                  </p>
                </div>
              )}

              {(snapshot.session.status === 'QUESTION' || snapshot.session.status === 'REVEAL') &&
                snapshot.currentQuestion && (
                  <div className="mt-5 space-y-4">
                    <div className="text-xs text-slate-500">
                      Pregunta {snapshot.session.currentQuestionIndex + 1} de {snapshot.session.totalQuestions} · {snapshot.currentQuestion.competency} · Valor: {snapshot.currentQuestion.points.toFixed(2)} pts · {snapshot.currentAnsweredCount} respuestas
                    </div>
                    <h2 className="font-display text-xl font-semibold text-slate-900">
                      {snapshot.currentQuestion.prompt}
                    </h2>
                    {snapshot.currentQuestion.imageDataUrl && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-center">
                        <img
                          src={snapshot.currentQuestion.imageDataUrl}
                          alt="Imagen de la pregunta"
                          className="mx-auto max-h-72 rounded object-contain"
                        />
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {(['A', 'B', 'C', 'D'] as const).map((opt) => {
                        const q = snapshot.currentQuestion!;
                        const text = opt === 'A' ? q.optionA : opt === 'B' ? q.optionB : opt === 'C' ? q.optionC : q.optionD;
                        const isReveal = snapshot.session.status === 'REVEAL';
                        const isCorrect = q.correctOption === opt;
                        const colors = {
                          A: 'border-sky-200 bg-sky-50/70 text-sky-950 hover:bg-sky-100',
                          B: 'border-amber-200 bg-amber-50/70 text-amber-950 hover:bg-amber-100',
                          C: 'border-emerald-200 bg-emerald-50/70 text-emerald-950 hover:bg-emerald-100',
                          D: 'border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100',
                        };
                        return (
                          <button
                            key={opt}
                            disabled={isHostMode || isReveal || answeredQIndex === q.questionIndex}
                            onClick={() => handleAnswer(opt)}
                            className={`flex items-center gap-3 rounded-lg border p-4 text-left text-sm font-medium transition-colors ${
                              isReveal && isCorrect
                                ? 'border-emerald-600 bg-emerald-100 text-emerald-950'
                                : colors[opt]
                            } disabled:opacity-80`}
                          >
                            <span className="font-mono text-base font-bold">{opt}</span>
                            <span>{text}</span>
                            {isReveal && isCorrect && <CheckCircle2 className="ml-auto h-5 w-5 text-emerald-700" />}
                          </button>
                        );
                      })}
                    </div>

                    {answerAck && !isHostMode && (
                      <div className={`rounded-lg border px-4 py-3 text-sm ${answerAck.isCorrect ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-800'}`}>
                        {answerAck.isCorrect ? (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">
                              ¡Correcto! +{answerAck.speedPoints ?? 0} pts de ranking ({answerAck.responseSec ?? 0}s)
                            </span>
                            <span className="text-xs font-medium text-emerald-800">
                              Aporte nota académica: +{answerAck.pointsAwarded.toFixed(2)} / 5.0
                            </span>
                          </div>
                        ) : (
                          <span>
                            Respuesta registrada ({answerAck.responseSec ?? 0}s · 0 pts ranking). Espera la revelación del docente.
                          </span>
                        )}
                      </div>
                    )}

                    {snapshot.session.status === 'REVEAL' && snapshot.currentQuestion.explanation && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                        <strong>Explicación:</strong> {snapshot.currentQuestion.explanation}
                      </div>
                    )}
                  </div>
                )}

              {snapshot.session.status === 'FINISHED' && (
                <div className="mt-4 space-y-5">
                  {/* Podio de premiación basado en puntos por velocidad (100 a 50) */}
                  {snapshot.leaderboard.length > 0 && (
                    <div className="rounded-xl border border-[#F5C400] bg-gradient-to-br from-[#1A2B6D] to-[#0A5EB0] p-5 text-white">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Trophy className="h-5 w-5 text-[#F5C400]" />
                          <h3 className="font-display text-base font-semibold">Podio de premiación</h3>
                        </div>
                        <span className="rounded bg-white/15 px-2.5 py-0.5 text-[11px] font-medium text-slate-100">
                          Puntos por velocidad (100–50) solo para premiar · Nota = (correctas/total) × 5.0
                        </span>
                      </div>
                      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {snapshot.leaderboard.slice(0, 3).map((p, idx) => {
                          const medal = idx === 0 ? '1° Lugar' : idx === 1 ? '2° Lugar' : '3° Lugar';
                          const cardBg =
                            idx === 0
                              ? 'border-[#F5C400] bg-[#F5C400]/20'
                              : idx === 1
                                ? 'border-white/40 bg-white/15'
                                : 'border-white/25 bg-white/10';
                          return (
                            <div key={p.id} className={`rounded-lg border p-3.5 text-center ${cardBg}`}>
                              <div className="text-[11px] font-bold uppercase tracking-wider text-[#F5C400]">{medal}</div>
                              <div className="mt-1 truncate text-sm font-semibold text-white">{p.displayName}</div>
                              <div className="mt-1 font-mono text-xl font-bold text-white">{p.totalScore} pts</div>
                              <div className="text-[11px] text-slate-200">
                                {p.correctCount}/{snapshot.session.totalQuestions} aciertos · Nota{' '}
                                <strong>{p.grade5.toFixed(2)}</strong> / 5.0
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="font-display text-lg font-semibold text-slate-900">
                      Resumen final por pregunta
                    </div>
                    <button
                      onClick={() => openReport(snapshot.session.roomCode)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
                    >
                      {isHostMode ? <BarChart3 className="h-3.5 w-3.5" /> : <Target className="h-3.5 w-3.5" />}
                      {isHostMode ? 'Ver informe docente y plan grupal' : 'Ver retroalimentación y plan de mejora'}
                    </button>
                  </div>
                  <div className="space-y-3">
                    {snapshot.questionSummary.map((qs, idx) => (
                      <div key={qs.questionIndex} className="rounded-lg border border-slate-200 p-3">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-900">
                            {idx + 1}. {qs.prompt}
                          </span>
                          <span className="shrink-0 font-mono tabular-nums text-emerald-700">
                            {qs.accuracyPct}% acierto ({qs.correctCount}/{qs.totalResponses})
                          </span>
                        </div>
                        <div className="mt-2 flex gap-4 font-mono text-[11px] text-slate-600">
                          <span>A: {qs.counts.A}</span>
                          <span>B: {qs.counts.B}</span>
                          <span>C: {qs.counts.C}</span>
                          <span>D: {qs.counts.D}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Host Controls */}
              {isHostMode && (
                <div className="mt-6 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                  {snapshot.session.status === 'LOBBY' && (
                    <button onClick={() => handleHostControl('start')} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]">
                      <Play className="h-4 w-4" /> Iniciar primera pregunta
                    </button>
                  )}
                  {snapshot.session.status === 'QUESTION' && (
                    <button onClick={() => handleHostControl('reveal')} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700">
                      <CheckCircle2 className="h-4 w-4" /> Revelar respuesta
                    </button>
                  )}
                  {snapshot.session.status === 'REVEAL' && (
                    <button onClick={() => handleHostControl('next')} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]">
                      <ArrowRight className="h-4 w-4" /> Siguiente pregunta
                    </button>
                  )}
                  {snapshot.session.status !== 'FINISHED' && (
                    <button onClick={() => handleHostControl('finish')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
                      <Flag className="h-4 w-4" /> Finalizar sala
                    </button>
                  )}
                  {snapshot.session.status === 'FINISHED' && !snapshot.session.pushedActivityId && (
                    <button onClick={handlePushToProcedural} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-sm font-medium text-white hover:bg-[#084C8F]">
                      <Upload className="h-4 w-4" /> Enviar notas a procedimental
                    </button>
                  )}
                  {snapshot.session.pushedActivityId && (
                    <span className="self-center text-xs font-medium text-emerald-700">
                      Exportado a planilla procedimental (Actividad #{snapshot.session.pushedActivityId}).
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Live Leaderboard */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Posiciones en vivo ({snapshot.leaderboard.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Velocidad (100→50 pts/preg.) solo premia · Nota académica exacta / 5.0
              </p>
            </div>
            <div className="divide-y divide-slate-100">
              {snapshot.leaderboard.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">Sin participantes aún.</div>
              ) : (
                snapshot.leaderboard.map((p) => (
                  <div key={p.id} className="flex items-center justify-between px-5 py-3 text-sm">
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold ${
                          p.rank === 1
                            ? 'bg-[#F5C400] text-[#1A2B6D]'
                            : p.rank === 2
                              ? 'bg-slate-200 text-slate-800'
                              : p.rank === 3
                                ? 'bg-amber-100 text-amber-900'
                                : 'text-slate-500'
                        }`}
                      >
                        {p.rank}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-900">{p.displayName}</div>
                        <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                          <span>{p.correctCount}/{snapshot.session.totalQuestions} aciertos</span>
                          <span>· Nota <strong className="font-mono text-[#0A5EB0]">{p.grade5.toFixed(2)}</strong></span>
                          {snapshot.session.status === 'REVEAL' && p.lastQuestionPoints !== null && p.lastQuestionPoints !== undefined && (
                            <span
                              className={`font-mono font-semibold ${
                                p.lastQuestionCorrect ? 'text-emerald-700' : 'text-red-600'
                              }`}
                            >
                              {p.lastQuestionCorrect ? `+${p.lastQuestionPoints}` : '0'} ({p.lastResponseSec ?? 0}s)
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 pl-2">
                      <div className="font-mono font-bold tabular-nums text-[#1A2B6D]">
                        {p.totalScore}
                      </div>
                      <div className="text-[10px] text-slate-400">pts</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="h-48 animate-pulse rounded-lg border border-slate-200 bg-white" />
      )}
    </div>
  );
}
