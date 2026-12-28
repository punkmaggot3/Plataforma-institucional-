import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  questionBank,
  quizAnswers,
  quizParticipants,
  quizSessions,
} from '../db/schema.ts';
import {
  computeQuizGrade,
  computeQuizPointsPerQuestion,
  computeQuizSpeedScore,
  generateImprovementPlan,
  mapToIcfesArea,
} from '../shared/icfes.ts';

export interface QuizQuestionSnapshot {
  index: number;
  bankQuestionId: number | null;
  source: 'BANK' | 'CUSTOM';
  area: string;
  competency: string;
  component: string;
  dbaText: string;
  prompt: string;
  imageDataUrl?: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctOption: 'A' | 'B' | 'C' | 'D';
  explanation: string;
  timeLimitSeconds: number;
}

interface ClientMeta {
  ws: WebSocket;
  roomCode: string;
  role: 'HOST' | 'PLAYER';
  participantId?: number;
  displayName?: string;
}

const rooms = new Map<string, Set<ClientMeta>>();

function broadcast(roomCode: string, payload: unknown) {
  const clients = rooms.get(roomCode.toUpperCase());
  if (!clients) return;
  const serialized = JSON.stringify(payload);
  for (const client of clients) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(serialized);
    }
  }
}

export async function loadSessionQuestions(session: typeof quizSessions.$inferSelect): Promise<QuizQuestionSnapshot[]> {
  try {
    const parsed = JSON.parse(session.questionsSnapshotJson || '[]') as QuizQuestionSnapshot[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((q, idx) => ({
        ...q,
        index: idx,
        timeLimitSeconds: Math.max(5, Math.min(180, Number(q.timeLimitSeconds || session.defaultTimeLimitSeconds || 25))),
      }));
    }
  } catch {
    // fall back to legacy questionIdsJson
  }

  const questionIds: number[] = JSON.parse(session.questionIdsJson || '[]');
  if (questionIds.length === 0) return [];
  const qRows = await db.select().from(questionBank).where(inArray(questionBank.id, questionIds));
  return questionIds
    .map((id) => qRows.find((q) => q.id === id))
    .filter((q): q is NonNullable<typeof q> => Boolean(q))
    .map((q, idx) => ({
      index: idx,
      bankQuestionId: q.id,
      source: 'BANK' as const,
      area: mapToIcfesArea(q.area || 'General'),
      competency: q.competency || 'Competencia general',
      component: q.component || '',
      dbaText: q.dbaText || '',
      prompt: q.prompt,
      imageDataUrl: q.imageDataUrl || '',
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      correctOption: (['A', 'B', 'C', 'D'].includes(q.correctOption) ? q.correctOption : 'A') as 'A' | 'B' | 'C' | 'D',
      explanation: q.explanation || '',
      timeLimitSeconds: q.timeLimitSeconds || session.defaultTimeLimitSeconds || 25,
    }));
}

export async function buildRoomSnapshot(roomCode: string) {
  const code = roomCode.toUpperCase().trim();
  const [session] = await db
    .select()
    .from(quizSessions)
    .where(eq(quizSessions.roomCode, code))
    .limit(1);

  if (!session) return null;

  const orderedQuestions = await loadSessionQuestions(session);
  const totalQ = Math.max(1, orderedQuestions.length);
  const maxScore = session.maxScore || 5.0;
  const pointsPerQuestion = computeQuizPointsPerQuestion(totalQ, maxScore);

  const participants = await db
    .select()
    .from(quizParticipants)
    .where(eq(quizParticipants.sessionId, session.id))
    .orderBy(desc(quizParticipants.totalScore), desc(quizParticipants.correctCount), quizParticipants.joinedAt);

  const answers = await db
    .select()
    .from(quizAnswers)
    .where(eq(quizAnswers.sessionId, session.id));

  const currentQ =
    session.currentQuestionIndex >= 0 && session.currentQuestionIndex < orderedQuestions.length
      ? orderedQuestions[session.currentQuestionIndex]
      : null;

  const questionSummary = orderedQuestions.map((q) => {
    const qAns = answers.filter(
      (a) => a.questionIndex === q.index || (a.questionIndex === 0 && q.bankQuestionId !== null && a.questionId === q.bankQuestionId)
    );
    const counts = { A: 0, B: 0, C: 0, D: 0 };
    for (const a of qAns) {
      if (a.selectedOption === 'A') counts.A += 1;
      if (a.selectedOption === 'B') counts.B += 1;
      if (a.selectedOption === 'C') counts.C += 1;
      if (a.selectedOption === 'D') counts.D += 1;
    }
    const correctCount = qAns.filter((a) => a.isCorrect).length;
    const hideKey = session.status === 'QUESTION' && currentQ?.index === q.index;
    return {
      questionId: q.bankQuestionId ?? -(q.index + 1),
      questionIndex: q.index,
      prompt: q.prompt,
      area: q.area,
      competency: q.competency,
      correctOption: hideKey ? undefined : q.correctOption,
      explanation: hideKey ? undefined : q.explanation,
      totalResponses: qAns.length,
      correctCount,
      accuracyPct: qAns.length > 0 ? Math.round((correctCount / qAns.length) * 100) : 0,
      counts,
    };
  });

  const currentAnsweredCount = currentQ
    ? answers.filter(
        (a) =>
          a.questionIndex === currentQ.index ||
          (a.questionIndex === 0 && currentQ.bankQuestionId !== null && a.questionId === currentQ.bankQuestionId)
      ).length
    : 0;

  return {
    session: {
      id: session.id,
      roomCode: session.roomCode,
      assignmentId: session.assignmentId,
      periodId: session.periodId,
      title: session.title,
      status: session.status,
      currentQuestionIndex: session.currentQuestionIndex,
      totalQuestions: orderedQuestions.length,
      maxScore,
      pointsPerQuestion,
      defaultTimeLimitSeconds: session.defaultTimeLimitSeconds,
      questionStartedAt: session.questionStartedAt?.toISOString() ?? null,
      pushedActivityId: session.pushedActivityId,
    },
    currentQuestion: currentQ
      ? {
          id: currentQ.bankQuestionId ?? -(currentQ.index + 1),
          questionIndex: currentQ.index,
          prompt: currentQ.prompt,
          imageDataUrl: currentQ.imageDataUrl || '',
          optionA: currentQ.optionA,
          optionB: currentQ.optionB,
          optionC: currentQ.optionC,
          optionD: currentQ.optionD,
          timeLimitSeconds: currentQ.timeLimitSeconds,
          points: pointsPerQuestion,
          area: currentQ.area,
          competency: currentQ.competency,
          correctOption: session.status === 'REVEAL' || session.status === 'FINISHED' ? currentQ.correctOption : undefined,
          explanation: session.status === 'REVEAL' || session.status === 'FINISHED' ? currentQ.explanation : undefined,
        }
      : null,
    currentAnsweredCount,
    leaderboard: participants.map((p, idx) => {
      const lastAns = currentQ
        ? answers.find(
            (a) =>
              a.participantId === p.id &&
              (a.questionIndex === currentQ.index ||
                (a.questionIndex === 0 && currentQ.bankQuestionId !== null && a.questionId === currentQ.bankQuestionId))
          )
        : undefined;
      return {
        rank: idx + 1,
        id: p.id,
        studentUserId: p.studentUserId,
        displayName: p.displayName,
        totalScore: p.totalScore,
        correctCount: p.correctCount,
        grade5: computeQuizGrade(p.correctCount, totalQ, maxScore),
        lastQuestionPoints: lastAns ? lastAns.pointsAwarded : null,
        lastQuestionCorrect: lastAns ? lastAns.isCorrect : null,
        lastResponseSec: lastAns ? Math.round((lastAns.responseMs / 1000) * 10) / 10 : null,
      };
    }),
    questionSummary,
  };
}

export async function buildQuizSessionReport(roomCode: string, viewerUserId: number, isStaff: boolean) {
  const code = roomCode.toUpperCase().trim();
  const [session] = await db
    .select()
    .from(quizSessions)
    .where(eq(quizSessions.roomCode, code))
    .limit(1);
  if (!session) return null;

  const questions = await loadSessionQuestions(session);
  const totalQ = Math.max(1, questions.length);
  const maxScore = session.maxScore || 5.0;
  const pointsPerQuestion = computeQuizPointsPerQuestion(totalQ, maxScore);

  const [participants, answers] = await Promise.all([
    db
      .select()
      .from(quizParticipants)
      .where(eq(quizParticipants.sessionId, session.id))
      .orderBy(desc(quizParticipants.totalScore), desc(quizParticipants.correctCount)),
    db.select().from(quizAnswers).where(eq(quizAnswers.sessionId, session.id)),
  ]);

  const matchAnswer = (a: typeof answers[number], q: QuizQuestionSnapshot) =>
    a.questionIndex === q.index ||
    (a.questionIndex === 0 && q.bankQuestionId !== null && a.questionId === q.bankQuestionId);

  if (!isStaff) {
    const me = participants.find((p) => p.studentUserId === viewerUserId);
    const myAnswers = me ? answers.filter((a) => a.participantId === me.id) : [];
    const details = questions.map((q) => {
      const ans = myAnswers.find((a) => matchAnswer(a, q));
      return {
        questionIndex: q.index,
        area: q.area,
        competency: q.competency,
        component: q.component,
        dbaText: q.dbaText,
        prompt: q.prompt,
        imageDataUrl: q.imageDataUrl || '',
        optionA: q.optionA,
        optionB: q.optionB,
        optionC: q.optionC,
        optionD: q.optionD,
        selectedOption: ans?.selectedOption || '',
        correctOption: q.correctOption,
        isCorrect: Boolean(ans?.isCorrect),
        speedPoints: ans?.pointsAwarded ?? 0,
        responseSec: ans ? Math.round((ans.responseMs / 1000) * 10) / 10 : null,
        explanation:
          q.explanation ||
          `La respuesta correcta era la opción ${q.correctOption}. Repasa "${q.competency}" para afianzar este tema.`,
        pointsEarned: ans?.isCorrect ? pointsPerQuestion : 0,
      };
    });
    const correctCount = details.filter((d) => d.isCorrect).length;
    return {
      scope: 'ESTUDIANTE' as const,
      session: {
        roomCode: session.roomCode,
        title: session.title,
        totalQuestions: questions.length,
        maxScore,
        pointsPerQuestion,
      },
      myResult: {
        displayName: me?.displayName ?? 'Estudiante',
        correctCount,
        totalQuestions: questions.length,
        totalSpeedScore: me?.totalScore ?? 0,
        rank: me ? participants.findIndex((p) => p.id === me.id) + 1 : null,
        grade5: computeQuizGrade(correctCount, totalQ, maxScore),
      },
      details,
      improvementPlan: generateImprovementPlan(details, 'ESTUDIANTE'),
    };
  }

  // Staff / teacher diagnostic report
  const questionStats = questions
    .map((q) => {
      const qAns = answers.filter((a) => matchAnswer(a, q));
      const correct = qAns.filter((a) => a.isCorrect).length;
      const counts = { A: 0, B: 0, C: 0, D: 0 };
      for (const a of qAns) {
        if (a.selectedOption === 'A' || a.selectedOption === 'B' || a.selectedOption === 'C' || a.selectedOption === 'D') {
          counts[a.selectedOption] += 1;
        }
      }
      return {
        questionIndex: q.index,
        source: q.source,
        area: q.area,
        competency: q.competency,
        component: q.component,
        prompt: q.prompt,
        correctOption: q.correctOption,
        totalResponses: qAns.length,
        correctCount: correct,
        accuracyPct: qAns.length > 0 ? Math.round((correct / qAns.length) * 100) : 0,
        counts,
      };
    })
    .sort((a, b) => a.accuracyPct - b.accuracyPct);

  const planInputs = answers
    .map((a) => {
      const q = questions.find((x) => matchAnswer(a, x));
      if (!q) return null;
      return {
        area: q.area,
        competency: q.competency,
        component: q.component,
        dbaText: q.dbaText,
        isCorrect: a.isCorrect,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const studentGrades = participants.map((p) => {
    const pAns = answers.filter((a) => a.participantId === p.id);
    const avgMs = pAns.length > 0 ? Math.round(pAns.reduce((s, a) => s + a.responseMs, 0) / pAns.length) : 0;
    const missedTopics = Array.from(
      new Set(
        pAns
          .filter((a) => !a.isCorrect)
          .map((a) => questions.find((q) => matchAnswer(a, q))?.competency)
          .filter((x): x is string => Boolean(x))
      )
    );
    return {
      participantId: p.id,
      displayName: p.displayName,
      totalSpeedScore: p.totalScore,
      correctCount: p.correctCount,
      totalQuestions: questions.length,
      grade5: computeQuizGrade(p.correctCount, totalQ, maxScore),
      avgResponseSec: Math.round((avgMs / 1000) * 10) / 10,
      missedTopics,
    };
  });

  const avgGrade5 =
    studentGrades.length > 0
      ? Math.round((studentGrades.reduce((s, g) => s + g.grade5, 0) / studentGrades.length) * 100) / 100
      : 0;

  return {
    scope: 'DOCENTE' as const,
    session: {
      roomCode: session.roomCode,
      title: session.title,
      totalQuestions: questions.length,
      maxScore,
      pointsPerQuestion,
      pushedActivityId: session.pushedActivityId,
    },
    summary: {
      participantsCount: participants.length,
      avgGrade5,
      passCount: studentGrades.filter((s) => s.grade5 >= 3.0).length,
      failCount: studentGrades.filter((s) => s.grade5 < 3.0).length,
    },
    questionStats,
    students: studentGrades,
    improvementPlan: generateImprovementPlan(planInputs, 'DOCENTE'),
  };
}

export function broadcastRoomUpdate(roomCode: string) {
  void buildRoomSnapshot(roomCode).then((snapshot) => {
    if (snapshot) {
      broadcast(roomCode, { type: 'room:state', payload: snapshot });
    }
  });
}

export function attachQuizWebSocket(httpServer: HttpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/quiz' });

  wss.on('connection', (ws) => {
    let meta: ClientMeta | null = null;

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          roomCode?: string;
          role?: 'HOST' | 'PLAYER';
          participantId?: number;
          displayName?: string;
          selectedOption?: string;
          questionId?: number;
          questionIndex?: number;
        };

        const code = (msg.roomCode ?? '').toUpperCase().trim();
        if (!code) return;

        if (msg.type === 'room:join') {
          if (meta && rooms.has(meta.roomCode)) {
            rooms.get(meta.roomCode)!.delete(meta);
          }
          meta = {
            ws,
            roomCode: code,
            role: msg.role === 'HOST' ? 'HOST' : 'PLAYER',
            participantId: msg.participantId,
            displayName: msg.displayName,
          };
          if (!rooms.has(code)) {
            rooms.set(code, new Set());
          }
          rooms.get(code)!.add(meta);

          const snapshot = await buildRoomSnapshot(code);
          if (snapshot) {
            ws.send(JSON.stringify({ type: 'room:state', payload: snapshot }));
          } else {
            ws.send(JSON.stringify({ type: 'room:error', error: 'Sala no encontrada.' }));
          }
          return;
        }

        if (msg.type === 'room:sync') {
          const snapshot = await buildRoomSnapshot(code);
          if (snapshot) {
            ws.send(JSON.stringify({ type: 'room:state', payload: snapshot }));
          }
          return;
        }

        if (msg.type === 'room:answer' && msg.participantId && msg.selectedOption) {
          const opt = msg.selectedOption.toUpperCase();
          if (!['A', 'B', 'C', 'D'].includes(opt)) return;

          const [session] = await db
            .select()
            .from(quizSessions)
            .where(eq(quizSessions.roomCode, code))
            .limit(1);
          if (!session || session.status !== 'QUESTION') return;

          const orderedQuestions = await loadSessionQuestions(session);
          const qIdx =
            typeof msg.questionIndex === 'number' && msg.questionIndex >= 0
              ? msg.questionIndex
              : session.currentQuestionIndex;
          const q = orderedQuestions[qIdx];
          if (!q) return;

          // Prevent duplicate answers for same participant+questionIndex
          const existing = await db
            .select()
            .from(quizAnswers)
            .where(
              and(
                eq(quizAnswers.sessionId, session.id),
                eq(quizAnswers.participantId, msg.participantId),
                eq(quizAnswers.questionIndex, q.index)
              )
            )
            .limit(1);
          if (existing.length > 0) return;

          const elapsedMs = session.questionStartedAt
            ? Math.max(0, Date.now() - session.questionStartedAt.getTime())
            : 0;
          const isCorrect = opt === q.correctOption;
          // Speed score for Kahoot live ranking / awards ONLY: scales linearly from 100 down to 50 if correct, 0 if incorrect
          const speedPoints = computeQuizSpeedScore(isCorrect, elapsedMs, q.timeLimitSeconds);
          const pointsPerQ = computeQuizPointsPerQuestion(orderedQuestions.length, session.maxScore || 5.0);

          await db.insert(quizAnswers).values({
            sessionId: session.id,
            participantId: msg.participantId,
            questionId: q.bankQuestionId,
            questionIndex: q.index,
            selectedOption: opt,
            isCorrect,
            responseMs: elapsedMs,
            pointsAwarded: speedPoints,
          });

          const [part] = await db
            .select()
            .from(quizParticipants)
            .where(eq(quizParticipants.id, msg.participantId))
            .limit(1);
          if (part) {
            await db
              .update(quizParticipants)
              .set({
                totalScore: part.totalScore + speedPoints,
                correctCount: part.correctCount + (isCorrect ? 1 : 0),
              })
              .where(eq(quizParticipants.id, part.id));
          }

          ws.send(
            JSON.stringify({
              type: 'room:answer_ack',
              payload: {
                questionIndex: q.index,
                questionId: q.bankQuestionId ?? -(q.index + 1),
                isCorrect,
                speedPoints,
                responseSec: Math.round((elapsedMs / 1000) * 10) / 10,
                pointsAwarded: isCorrect ? pointsPerQ : 0,
              },
            })
          );
          await broadcastRoomUpdate(code);
        }
      } catch (err) {
        console.error('WS quiz error:', err);
        ws.send(JSON.stringify({ type: 'room:error', error: 'Error procesando evento en tiempo real.' }));
      }
    });

    ws.on('close', () => {
      if (meta && rooms.has(meta.roomCode)) {
        rooms.get(meta.roomCode)!.delete(meta);
        if (rooms.get(meta.roomCode)!.size === 0) {
          rooms.delete(meta.roomCode);
        }
      }
    });
  });

  return wss;
}
