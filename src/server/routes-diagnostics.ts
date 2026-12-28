import { Router, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  campuses,
  courses,
  dbaCatalog,
  diagnosticAnswers,
  diagnosticAttempts,
  diagnosticTests,
  enrollments,
  externalAverages,
  grades,
  institutions,
  periods,
  questionBank,
  questionContexts,
  subjects,
  users,
} from '../db/schema.ts';
import {
  COORDINATOR_MAX_COMPARISON_COURSES,
  isRector,
  requireAuth,
  requireRoles,
  type AuthRequest,
} from '../middleware/auth.ts';
import { normalizeRole } from '../shared/grading.ts';
import {
  COORDINATOR_CSV_HEADERS,
  COURSE_CSV_HEADERS,
  QUESTION_CSV_HEADERS,
  STUDENT_CSV_HEADERS,
  SUBJECT_CSV_HEADERS,
  TEACHER_CSV_HEADERS,
  parseCoordinatorsCsv,
  parseCoursesCsv,
  parseQuestionsCsv,
  parseStudentsCsv,
  parseSubjectsCsv,
  parseTeachersCsv,
  toCsv,
} from '../shared/csv.ts';
import { fisherYatesShuffle } from '../shared/stats.ts';
import {
  ICFES_FUNDAMENTAL_AREAS,
  computeIcfesScores,
  generateImprovementPlan,
  getIcfesAreaLevel,
  getIcfesGlobalLevel,
  mapToIcfesArea,
  selectIcfesBalancedQuestions,
} from '../shared/icfes.ts';
import { getDiagnosticWeaknessAnalytics, logAudit } from './gradebook.ts';
import { hashPassword } from './password.ts';
import { isSafeImageDataUrl, safeParseJson, type ContextImage } from '../shared/media.ts';

export const diagnosticsRouter = Router();

function sendError(res: Response, status: number, message: string, err?: unknown) {
  if (err) console.error(`[DIAG ${status}] ${message}:`, err);
  res.status(status).json({ error: message });
}

function difficultyFromLevel(level: string): 'BASICO' | 'MEDIO' | 'AVANZADO' {
  const l = level.toLowerCase();
  if (l.includes('bás') || l.includes('bas') || l.includes('1') || l.includes('2')) return 'BASICO';
  if (l.includes('avan') || l.includes('alto') || l.includes('sup') || l.includes('4')) return 'AVANZADO';
  return 'MEDIO';
}

// ---------- BANCO DE PREGUNTAS (EXACT 14 COLUMNS) ----------

diagnosticsRouter.get('/questions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const gradeCode = String(req.query.gradeCode || '').trim();
    const area = String(req.query.area || '').trim();
    const competency = String(req.query.competency || '').trim();
    const difficulty = String(req.query.difficulty || '').trim();
    const user = req.appUser!;

    // Teachers only see questions for their assigned grade if specified (students cannot browse full question bank answer key)
    let forcedGradeCode = gradeCode;
    if (normalizeRole(user.role) === 'DOCENTE' && user.assignedGradeId) {
      const [g] = await db.select().from(grades).where(eq(grades.id, user.assignedGradeId)).limit(1);
      if (g) {
        if (gradeCode && gradeCode !== g.code) {
          return sendError(res, 403, 'Solo puedes consultar preguntas de tu grado asignado.');
        }
        forcedGradeCode = g.code;
      }
    }

    const rows = await db
      .select({
        id: questionBank.id,
        subjectId: questionBank.subjectId,
        subjectName: subjects.name,
        subjectCode: subjects.code,
        subjectArea: subjects.area,
        gradeCode: questionBank.gradeCode,
        area: questionBank.area,
        dbaId: questionBank.dbaId,
        dbaCode: dbaCatalog.dbaCode,
        dbaText: questionBank.dbaText,
        dbaStatement: dbaCatalog.statement,
        competency: questionBank.competency,
        component: questionBank.component,
        level: questionBank.level,
        difficulty: questionBank.difficulty,
        evidence: questionBank.evidence,
        context: questionBank.context,
        contextGroupId: questionBank.contextGroupId,
        contextGroupTitle: questionContexts.title,
        imageDataUrl: questionBank.imageDataUrl,
        prompt: questionBank.prompt,
        optionA: questionBank.optionA,
        optionB: questionBank.optionB,
        optionC: questionBank.optionC,
        optionD: questionBank.optionD,
        correctOption: questionBank.correctOption,
        explanation: questionBank.explanation,
        timeLimitSeconds: questionBank.timeLimitSeconds,
        points: questionBank.points,
        active: questionBank.active,
      })
      .from(questionBank)
      .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
      .leftJoin(dbaCatalog, eq(questionBank.dbaId, dbaCatalog.id))
      .leftJoin(questionContexts, eq(questionBank.contextGroupId, questionContexts.id))
      .where(eq(questionBank.active, true))
      .orderBy(desc(questionBank.id));

    const filtered = rows
      .map((q) => ({
        ...q,
        area: q.area || q.subjectArea,
        dbaText: q.dbaText || (q.dbaCode ? `${q.dbaCode}: ${q.dbaStatement ?? ''}` : ''),
        level: q.level || (q.difficulty === 'BASICO' ? 'Básico' : q.difficulty === 'AVANZADO' ? 'Avanzado' : 'Medio'),
      }))
      .filter((q) => {
        if (forcedGradeCode && q.gradeCode !== forcedGradeCode) return false;
        if (area && q.area.toLowerCase() !== area.toLowerCase()) return false;
        if (competency && q.competency !== competency) return false;
        if (difficulty && q.difficulty !== difficulty) return false;
        return true;
      });

    if (normalizeRole(user.role) === 'ESTUDIANTE') {
      return sendError(res, 403, 'Los estudiantes solo acceden a sus pruebas diagnósticas asignadas.');
    }

    res.json(filtered);
  } catch (err) {
    sendError(res, 500, 'No se pudo consultar el banco de preguntas.', err);
  }
});

const questionPayloadSchema = z.object({
  gradeCode: z.string().trim().min(1),
  area: z.string().trim().min(2),
  dbaText: z.string().trim().min(2),
  competency: z.string().trim().min(2),
  component: z.string().trim().min(2),
  level: z.string().trim().optional().default(''),
  evidence: z.string().trim().min(2),
  context: z.string().trim().optional().default(''),
  contextGroupId: z.number().int().positive().nullable().optional(),
  imageDataUrl: z.string().optional().default(''),
  prompt: z.string().trim().min(5),
  optionA: z.string().trim().min(1),
  optionB: z.string().trim().min(1),
  optionC: z.string().trim().min(1),
  optionD: z.string().trim().min(1),
  correctOption: z.enum(['A', 'B', 'C', 'D']),
  explanation: z.string().optional().default(''),
  timeLimitSeconds: z.number().int().min(10).max(180).optional().default(30),
  points: z.number().int().min(10).max(1000).optional().default(100),
  subjectId: z.number().int().positive().optional(),
  dbaId: z.number().int().nullable().optional(),
});

async function resolveSubjectForArea(area: string, subjectId?: number): Promise<number> {
  if (subjectId) return subjectId;
  const all = await db.select().from(subjects);
  const norm = area.toLowerCase();
  const matched =
    all.find((s) => s.area.toLowerCase() === norm || s.name.toLowerCase() === norm) ||
    all.find((s) => s.area.toLowerCase().includes(norm) || norm.includes(s.area.toLowerCase())) ||
    all[0];
  return matched ? matched.id : 1;
}

diagnosticsRouter.post(
  '/questions',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const parsed = questionPayloadSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos de pregunta inválidos.');
    try {
      const user = req.appUser!;
      if (normalizeRole(user.role) === 'DOCENTE' && user.assignedGradeId) {
        const [g] = await db.select().from(grades).where(eq(grades.id, user.assignedGradeId)).limit(1);
        if (g && parsed.data.gradeCode !== g.code) {
          return sendError(res, 403, 'Como docente solo puedes cargar preguntas para tu grado asignado.');
        }
      }
      if (parsed.data.imageDataUrl && !isSafeImageDataUrl(parsed.data.imageDataUrl)) {
        return sendError(res, 400, 'La imagen adjunta no es válida o supera el tamaño permitido (máx. 2 MB).');
      }
      const subjectId = await resolveSubjectForArea(parsed.data.area, parsed.data.subjectId);
      const [created] = await db
        .insert(questionBank)
        .values({
          subjectId,
          gradeCode: parsed.data.gradeCode,
          area: parsed.data.area,
          dbaId: parsed.data.dbaId ?? null,
          dbaText: parsed.data.dbaText,
          competency: parsed.data.competency,
          component: parsed.data.component,
          level: parsed.data.level,
          difficulty: difficultyFromLevel(parsed.data.level),
          evidence: parsed.data.evidence,
          context: parsed.data.context,
          contextGroupId: parsed.data.contextGroupId ?? null,
          imageDataUrl: parsed.data.imageDataUrl || '',
          prompt: parsed.data.prompt,
          optionA: parsed.data.optionA,
          optionB: parsed.data.optionB,
          optionC: parsed.data.optionC,
          optionD: parsed.data.optionD,
          correctOption: parsed.data.correctOption,
          explanation: parsed.data.explanation,
          timeLimitSeconds: parsed.data.timeLimitSeconds,
          points: parsed.data.points,
          updatedBy: user.email,
        })
        .returning();

      await logAudit({
        entityType: 'QUESTION',
        entityId: created.id,
        action: 'CREAR',
        newValue: `[${created.gradeCode}° · ${created.area}] ${created.prompt.slice(0, 80)}`,
        performedBy: user.id,
        performedByEmail: user.email,
      });
      res.status(201).json(created);
    } catch (err) {
      sendError(res, 500, 'No se pudo crear la pregunta.', err);
    }
  }
);

diagnosticsRouter.patch(
  '/questions/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    const parsed = questionPayloadSchema.partial().extend({ active: z.boolean().optional() }).safeParse(req.body);
    if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
    try {
      const [existing] = await db.select().from(questionBank).where(eq(questionBank.id, id)).limit(1);
      if (!existing) return sendError(res, 404, 'Pregunta no encontrada.');

      const patch: Partial<typeof questionBank.$inferInsert> = {
        updatedAt: new Date(),
        updatedBy: req.appUser!.email,
      };
      if (parsed.data.gradeCode !== undefined) patch.gradeCode = parsed.data.gradeCode;
      if (parsed.data.area !== undefined) {
        patch.area = parsed.data.area;
        patch.subjectId = await resolveSubjectForArea(parsed.data.area, parsed.data.subjectId);
      }
      if (parsed.data.dbaText !== undefined) patch.dbaText = parsed.data.dbaText;
      if (parsed.data.competency !== undefined) patch.competency = parsed.data.competency;
      if (parsed.data.component !== undefined) patch.component = parsed.data.component;
      if (parsed.data.level !== undefined) {
        patch.level = parsed.data.level;
        patch.difficulty = difficultyFromLevel(parsed.data.level);
      }
      if (parsed.data.evidence !== undefined) patch.evidence = parsed.data.evidence;
      if (parsed.data.context !== undefined) patch.context = parsed.data.context;
      if (parsed.data.contextGroupId !== undefined) patch.contextGroupId = parsed.data.contextGroupId;
      if (parsed.data.imageDataUrl !== undefined) {
        if (parsed.data.imageDataUrl && !isSafeImageDataUrl(parsed.data.imageDataUrl)) {
          return sendError(res, 400, 'La imagen adjunta no es válida o supera el tamaño permitido (máx. 2 MB).');
        }
        patch.imageDataUrl = parsed.data.imageDataUrl;
      }
      if (parsed.data.prompt !== undefined) patch.prompt = parsed.data.prompt;
      if (parsed.data.optionA !== undefined) patch.optionA = parsed.data.optionA;
      if (parsed.data.optionB !== undefined) patch.optionB = parsed.data.optionB;
      if (parsed.data.optionC !== undefined) patch.optionC = parsed.data.optionC;
      if (parsed.data.optionD !== undefined) patch.optionD = parsed.data.optionD;
      if (parsed.data.correctOption !== undefined) patch.correctOption = parsed.data.correctOption;
      if (parsed.data.explanation !== undefined) patch.explanation = parsed.data.explanation;
      if (parsed.data.active !== undefined) patch.active = parsed.data.active;

      const [updated] = await db.update(questionBank).set(patch).where(eq(questionBank.id, id)).returning();
      await logAudit({
        entityType: 'QUESTION',
        entityId: id,
        action: parsed.data.active === false ? 'ELIMINAR' : 'ACTUALIZAR',
        newValue: updated.prompt.slice(0, 80),
        performedBy: req.appUser!.id,
        performedByEmail: req.appUser!.email,
      });
      res.json(updated);
    } catch (err) {
      sendError(res, 500, 'No se pudo actualizar la pregunta.', err);
    }
  }
);

diagnosticsRouter.delete(
  '/questions/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!id) return sendError(res, 400, 'ID inválido.');
    try {
      const [updated] = await db
        .update(questionBank)
        .set({ active: false, updatedAt: new Date(), updatedBy: req.appUser!.email })
        .where(eq(questionBank.id, id))
        .returning();
      if (!updated) return sendError(res, 404, 'Pregunta no encontrada.');
      await logAudit({
        entityType: 'QUESTION',
        entityId: id,
        action: 'ELIMINAR',
        previousValue: updated.prompt.slice(0, 80),
        newValue: 'Inactiva',
        performedBy: req.appUser!.id,
        performedByEmail: req.appUser!.email,
      });
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 500, 'No se pudo eliminar la pregunta.', err);
    }
  }
);

// ---------- CONTEXTOS COMPARTIDOS MODELO ICFES 1+3 (TEXTO + IMÁGENES) ----------

const contextImageSchema = z.object({
  id: z.string().min(1).max(80),
  dataUrl: z.string().min(1),
  caption: z.string().max(400).optional().default(''),
});

const contextPayloadSchema = z.object({
  title: z.string().trim().min(3).max(200),
  gradeCode: z.string().trim().min(1).max(20),
  area: z.string().trim().min(2).max(100),
  bodyText: z.string().trim().max(15000).optional().default(''),
  images: z.array(contextImageSchema).max(6).optional().default([]),
});

function validateContextImages(images: ContextImage[]): string | null {
  for (const img of images) {
    if (!isSafeImageDataUrl(img.dataUrl)) {
      return 'Una de las imágenes del contexto no es válida o supera el tamaño permitido (máx. 2 MB).';
    }
  }
  return null;
}

diagnosticsRouter.get(
  '/question-contexts',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    try {
      const gradeCode = String(req.query.gradeCode || '').trim();
      const area = String(req.query.area || '').trim();
      const [contexts, qRows] = await Promise.all([
        db.select().from(questionContexts).where(eq(questionContexts.active, true)).orderBy(desc(questionContexts.id)),
        db
          .select({ id: questionBank.id, contextGroupId: questionBank.contextGroupId })
          .from(questionBank)
          .where(eq(questionBank.active, true)),
      ]);
      const filtered = contexts
        .filter((c) => {
          if (gradeCode && c.gradeCode !== gradeCode) return false;
          if (area && c.area.toLowerCase() !== area.toLowerCase()) return false;
          return true;
        })
        .map((c) => ({
          id: c.id,
          title: c.title,
          gradeCode: c.gradeCode,
          area: c.area,
          bodyText: c.bodyText,
          images: safeParseJson<ContextImage[]>(c.imagesJson, []),
          questionCount: qRows.filter((q) => q.contextGroupId === c.id).length,
          createdAt: c.createdAt.toISOString(),
        }));
      res.json(filtered);
    } catch (err) {
      sendError(res, 500, 'No se pudieron consultar los contextos ICFES 1+3.', err);
    }
  }
);

diagnosticsRouter.post(
  '/question-contexts',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const parsed = contextPayloadSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, parsed.error.issues[0]?.message || 'Contexto inválido.');
    if (!parsed.data.bodyText && parsed.data.images.length === 0) {
      return sendError(res, 400, 'El estímulo ICFES debe incluir texto o al menos una imagen.');
    }
    const imgErr = validateContextImages(parsed.data.images);
    if (imgErr) return sendError(res, 400, imgErr);

    try {
      const [created] = await db
        .insert(questionContexts)
        .values({
          title: parsed.data.title,
          gradeCode: parsed.data.gradeCode,
          area: parsed.data.area,
          bodyText: parsed.data.bodyText,
          imagesJson: JSON.stringify(parsed.data.images),
          createdBy: req.appUser!.id,
          updatedBy: req.appUser!.email,
        })
        .returning();
      res.status(201).json({
        ...created,
        images: parsed.data.images,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo crear el contexto ICFES.', err);
    }
  }
);

// Convenience atomic endpoint: 1 shared stimulus + N linked questions (modelo ICFES 1+3)
diagnosticsRouter.post(
  '/question-contexts/bundle',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const itemSchema = z.object({
      dbaText: z.string().trim().min(2),
      competency: z.string().trim().min(2),
      component: z.string().trim().min(2),
      level: z.string().trim().optional().default('Medio'),
      evidence: z.string().trim().min(2),
      imageDataUrl: z.string().optional().default(''),
      prompt: z.string().trim().min(5),
      optionA: z.string().trim().min(1),
      optionB: z.string().trim().min(1),
      optionC: z.string().trim().min(1),
      optionD: z.string().trim().min(1),
      correctOption: z.enum(['A', 'B', 'C', 'D']),
      explanation: z.string().optional().default(''),
    });
    const schema = contextPayloadSchema.extend({
      questions: z.array(itemSchema).min(2, 'Un bloque ICFES 1+3 debe contener al menos 2 preguntas relacionadas.').max(10),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos de bloque 1+3 inválidos.');
    if (!parsed.data.bodyText && parsed.data.images.length === 0) {
      return sendError(res, 400, 'Incluye el texto de lectura/contexto o al menos una imagen para el estímulo compartido.');
    }
    const imgErr = validateContextImages(parsed.data.images);
    if (imgErr) return sendError(res, 400, imgErr);
    for (const q of parsed.data.questions) {
      if (q.imageDataUrl && !isSafeImageDataUrl(q.imageDataUrl)) {
        return sendError(res, 400, 'Una imagen de las preguntas vinculadas no es válida o supera el tamaño permitido.');
      }
    }

    try {
      const user = req.appUser!;
      const subjectId = await resolveSubjectForArea(parsed.data.area);
      const result = await db.transaction(async (tx) => {
        const [ctx] = await tx
          .insert(questionContexts)
          .values({
            title: parsed.data.title,
            gradeCode: parsed.data.gradeCode,
            area: parsed.data.area,
            bodyText: parsed.data.bodyText,
            imagesJson: JSON.stringify(parsed.data.images),
            createdBy: user.id,
            updatedBy: user.email,
          })
          .returning();

        const createdQuestions = [];
        for (const q of parsed.data.questions) {
          const [inserted] = await tx
            .insert(questionBank)
            .values({
              subjectId,
              gradeCode: parsed.data.gradeCode,
              area: parsed.data.area,
              dbaText: q.dbaText,
              competency: q.competency,
              component: q.component,
              level: q.level,
              difficulty: difficultyFromLevel(q.level),
              evidence: q.evidence,
              context: parsed.data.bodyText.slice(0, 600) || parsed.data.title,
              contextGroupId: ctx.id,
              imageDataUrl: q.imageDataUrl || '',
              prompt: q.prompt,
              optionA: q.optionA,
              optionB: q.optionB,
              optionC: q.optionC,
              optionD: q.optionD,
              correctOption: q.correctOption,
              explanation: q.explanation,
              updatedBy: user.email,
            })
            .returning();
          createdQuestions.push(inserted);
        }
        return { context: ctx, questions: createdQuestions };
      });

      await logAudit({
        entityType: 'QUESTION_CONTEXT',
        entityId: result.context.id,
        action: 'CREAR_BLOQUE_ICFES_1_MAS_N',
        newValue: `${result.context.title} (${result.questions.length} preguntas vinculadas · Grado ${parsed.data.gradeCode}° · ${parsed.data.area})`,
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.status(201).json({
        context: { ...result.context, images: parsed.data.images },
        questions: result.questions,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo guardar el bloque ICFES 1+3.', err);
    }
  }
);

diagnosticsRouter.delete(
  '/question-contexts/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!id) return sendError(res, 400, 'ID inválido.');
    try {
      await db
        .update(questionContexts)
        .set({ active: false, updatedAt: new Date(), updatedBy: req.appUser!.email })
        .where(eq(questionContexts.id, id));
      await db.update(questionBank).set({ contextGroupId: null }).where(eq(questionBank.contextGroupId, id));
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 500, 'No se pudo eliminar el contexto ICFES.', err);
    }
  }
);

// Helper to keep questions sharing the same ICFES 1+3 contextGroupId contiguous when shuffling
function shufflePreservingContextGroups<T extends { id: number; contextGroupId: number | null }>(rows: T[]): number[] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const key = r.contextGroupId ? `ctx-${r.contextGroupId}` : `q-${r.id}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }
  const shuffledKeys = fisherYatesShuffle(Array.from(groups.keys()));
  const result: number[] = [];
  for (const k of shuffledKeys) {
    const members = groups.get(k)!;
    // Keep linked questions in creation order (1, 2, 3...) under their shared stimulus
    members.sort((a, b) => a.id - b.id);
    for (const m of members) result.push(m.id);
  }
  return result;
}

// ---------- PRUEBAS DIAGNÓSTICAS ICFES (CON TEMPORIZADOR, REANUDACIÓN E INFORMES) ----------

async function buildAttemptFeedbackPayload(attemptId: number) {
  const [attempt] = await db
    .select()
    .from(diagnosticAttempts)
    .where(eq(diagnosticAttempts.id, attemptId))
    .limit(1);
  if (!attempt) return null;

  const [student] = await db
    .select({ id: users.id, fullName: users.fullName, documentNumber: users.documentNumber })
    .from(users)
    .where(eq(users.id, attempt.studentUserId))
    .limit(1);
  const [courseRow] = await db.select().from(courses).where(eq(courses.id, attempt.courseId)).limit(1);
  const [testRow] = attempt.testId
    ? await db.select().from(diagnosticTests).where(eq(diagnosticTests.id, attempt.testId)).limit(1)
    : [null];

  const ansRows = await db
    .select()
    .from(diagnosticAnswers)
    .where(eq(diagnosticAnswers.attemptId, attempt.id));

  const orderIds: number[] = JSON.parse(attempt.questionOrderJson || '[]');
  const qIds = orderIds.length > 0 ? orderIds : ansRows.map((a) => a.questionId);
  const qRows =
    qIds.length > 0
      ? await db
          .select({
            id: questionBank.id,
            area: questionBank.area,
            subjectArea: subjects.area,
            dbaText: questionBank.dbaText,
            competency: questionBank.competency,
            component: questionBank.component,
            level: questionBank.level,
            evidence: questionBank.evidence,
            context: questionBank.context,
            contextGroupId: questionBank.contextGroupId,
            imageDataUrl: questionBank.imageDataUrl,
            prompt: questionBank.prompt,
            optionA: questionBank.optionA,
            optionB: questionBank.optionB,
            optionC: questionBank.optionC,
            optionD: questionBank.optionD,
            correctOption: questionBank.correctOption,
            explanation: questionBank.explanation,
          })
          .from(questionBank)
          .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
          .where(inArray(questionBank.id, qIds))
      : [];

  const ctxIds = Array.from(
    new Set(qRows.map((q) => q.contextGroupId).filter((id): id is number => Boolean(id)))
  );
  const ctxRows =
    ctxIds.length > 0
      ? await db.select().from(questionContexts).where(inArray(questionContexts.id, ctxIds))
      : [];
  const contextGroups: Record<number, { id: number; title: string; area: string; bodyText: string; images: ContextImage[] }> = {};
  for (const c of ctxRows) {
    contextGroups[c.id] = {
      id: c.id,
      title: c.title,
      area: c.area,
      bodyText: c.bodyText,
      images: safeParseJson<ContextImage[]>(c.imagesJson, []),
    };
  }

  const qMap = new Map(qRows.map((q) => [q.id, q]));
  const aMap = new Map(ansRows.map((a) => [a.questionId, a]));

  const details = qIds
    .map((qid) => {
      const q = qMap.get(qid);
      if (!q) return null;
      const ans = aMap.get(qid);
      const selectedOption = ans?.selectedOption || '';
      const isCorrect = Boolean(ans?.isCorrect);
      return {
        questionId: q.id,
        area: mapToIcfesArea(q.area || q.subjectArea || 'General'),
        dbaText: q.dbaText || '',
        competency: q.competency || '',
        component: q.component || '',
        level: q.level || '',
        evidence: q.evidence || '',
        context: q.context || '',
        contextGroupId: q.contextGroupId ?? null,
        imageDataUrl: q.imageDataUrl || '',
        prompt: q.prompt,
        optionA: q.optionA,
        optionB: q.optionB,
        optionC: q.optionC,
        optionD: q.optionD,
        selectedOption,
        correctOption: q.correctOption,
        isCorrect,
        explanation:
          q.explanation ||
          `La respuesta correcta es la opción ${q.correctOption}. Revisa la evidencia "${q.evidence || q.competency}" para afianzar este concepto.`,
      };
    })
    .filter((d): d is NonNullable<typeof d> => Boolean(d));

  const icfesSummary = computeIcfesScores(details.map((d) => ({ area: d.area, isCorrect: d.isCorrect })));
  const improvementPlan =
    details.length > 0
      ? generateImprovementPlan(details, 'ESTUDIANTE')
      : JSON.parse(attempt.improvementPlanJson || '[]');

  return {
    attempt: {
      id: attempt.id,
      testId: attempt.testId,
      testTitle: testRow?.title ?? 'Prueba diagnóstica ICFES',
      studentName: student?.fullName ?? 'Estudiante',
      documentNumber: student?.documentNumber ?? '',
      courseCode: courseRow?.code ?? '',
      status: attempt.status,
      totalQuestions: attempt.totalQuestions,
      correctCount: attempt.correctCount,
      scoreScaled: attempt.scoreScaled,
      icfesGlobalScore: attempt.icfesGlobalScore ?? icfesSummary.globalScore,
      startedAt: attempt.startedAt.toISOString(),
      submittedAt: attempt.submittedAt.toISOString(),
    },
    icfes: icfesSummary,
    contextGroups,
    details,
    improvementPlan,
  };
}

async function finalizeAttemptRecord(
  attemptId: number,
  extraAnswers?: Record<string, string>,
  forcedStatus: 'FINALIZADA' | 'EXPIRADA' = 'FINALIZADA'
) {
  const [attempt] = await db
    .select()
    .from(diagnosticAttempts)
    .where(eq(diagnosticAttempts.id, attemptId))
    .limit(1);
  if (!attempt) return null;

  if (attempt.status === 'FINALIZADA' || attempt.status === 'EXPIRADA') {
    return buildAttemptFeedbackPayload(attempt.id);
  }

  const saved: Record<string, string> = {
    ...JSON.parse(attempt.savedAnswersJson || '{}'),
    ...(extraAnswers ?? {}),
  };

  let qIds: number[] = JSON.parse(attempt.questionOrderJson || '[]');
  if (qIds.length === 0 && attempt.testId) {
    const [testRow] = await db
      .select({ questionIdsJson: diagnosticTests.questionIdsJson })
      .from(diagnosticTests)
      .where(eq(diagnosticTests.id, attempt.testId))
      .limit(1);
    qIds = testRow ? JSON.parse(testRow.questionIdsJson || '[]') : [];
  }
  if (qIds.length === 0) {
    qIds = Object.keys(saved).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  }

  const qRows =
    qIds.length > 0
      ? await db
          .select({
            id: questionBank.id,
            area: questionBank.area,
            subjectArea: subjects.area,
            dbaText: questionBank.dbaText,
            competency: questionBank.competency,
            component: questionBank.component,
            evidence: questionBank.evidence,
            correctOption: questionBank.correctOption,
          })
          .from(questionBank)
          .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
          .where(inArray(questionBank.id, qIds))
      : [];

  const qMap = new Map(qRows.map((q) => [q.id, q]));
  const evaluated = qIds
    .map((qid) => {
      const q = qMap.get(qid);
      if (!q) return null;
      const rawOpt = String(saved[String(qid)] ?? '').toUpperCase();
      const selectedOption = ['A', 'B', 'C', 'D'].includes(rawOpt) ? rawOpt : '';
      const isCorrect = selectedOption !== '' && selectedOption === q.correctOption;
      return {
        questionId: q.id,
        selectedOption,
        isCorrect,
        area: mapToIcfesArea(q.area || q.subjectArea || 'General'),
        competency: q.competency || '',
        component: q.component || '',
        dbaText: q.dbaText || '',
        evidence: q.evidence || '',
      };
    })
    .filter((ev): ev is NonNullable<typeof ev> => Boolean(ev));

  const icfes = computeIcfesScores(evaluated.map((e) => ({ area: e.area, isCorrect: e.isCorrect })));
  const plan = generateImprovementPlan(evaluated, 'ESTUDIANTE');

  // Replace answers cleanly for this attempt
  await db.delete(diagnosticAnswers).where(eq(diagnosticAnswers.attemptId, attempt.id));
  if (evaluated.length > 0) {
    await db.insert(diagnosticAnswers).values(
      evaluated.map((ev) => ({
        attemptId: attempt.id,
        questionId: ev.questionId,
        selectedOption: ev.selectedOption || 'N',
        isCorrect: ev.isCorrect,
      }))
    );
  }

  await db
    .update(diagnosticAttempts)
    .set({
      status: forcedStatus,
      totalQuestions: evaluated.length,
      correctCount: icfes.correctCount,
      scoreScaled: icfes.scoreScaled5,
      savedAnswersJson: JSON.stringify(saved),
      icfesGlobalScore: icfes.globalScore,
      icfesAreaScoresJson: JSON.stringify(icfes.areaScores),
      improvementPlanJson: JSON.stringify(plan),
      submittedAt: new Date(),
    })
    .where(eq(diagnosticAttempts.id, attempt.id));

  return buildAttemptFeedbackPayload(attempt.id);
}

diagnosticsRouter.get('/diagnostic/tests', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);

    const [allTests, allGrades, allCampuses, allPeriods, allAttempts] = await Promise.all([
      db.select().from(diagnosticTests).where(eq(diagnosticTests.active, true)).orderBy(desc(diagnosticTests.createdAt)),
      db.select().from(grades),
      db.select().from(campuses),
      db.select().from(periods),
      db.select().from(diagnosticAttempts),
    ]);

    let studentCourse: { id: number; gradeId: number; campusId: number; shift: string } | null = null;
    if (role === 'ESTUDIANTE') {
      const [enr] = await db
        .select({ courseId: enrollments.courseId })
        .from(enrollments)
        .where(and(eq(enrollments.studentUserId, user.id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        .limit(1);
      if (enr) {
        const [c] = await db.select().from(courses).where(eq(courses.id, enr.courseId)).limit(1);
        if (c) studentCourse = { id: c.id, gradeId: c.gradeId, campusId: c.campusId, shift: c.shift };
      }
    }

    const visible = allTests.filter((t) => {
      const targetCourseIds: number[] = JSON.parse(t.targetCourseIdsJson || '[]');
      if (role === 'RECTOR') return true;
      if (role === 'COORDINADOR') {
        return t.campusId === null || t.campusId === user.campusId;
      }
      if (role === 'DOCENTE') {
        if (user.assignedGradeId && t.gradeId !== user.assignedGradeId) return false;
        if (t.campusId && user.campusId && t.campusId !== user.campusId) return false;
        return true;
      }
      if (!studentCourse || t.status !== 'ACTIVA') return false;
      if (t.gradeId !== studentCourse.gradeId) return false;
      if (t.campusId !== null && t.campusId !== studentCourse.campusId) return false;
      if (t.shift && t.shift.toLowerCase() !== studentCourse.shift.toLowerCase()) return false;
      if (targetCourseIds.length > 0 && !targetCourseIds.includes(studentCourse.id)) return false;
      return true;
    });

    const nowMs = Date.now();
    const mapped = visible.map((t) => {
      const g = allGrades.find((x) => x.id === t.gradeId);
      const cp = t.campusId ? allCampuses.find((x) => x.id === t.campusId) : null;
      const p = allPeriods.find((x) => x.id === t.periodId);
      const testAttempts = allAttempts.filter((a) => a.testId === t.id);
      const finishedAttempts = testAttempts.filter((a) => a.status !== 'EN_PROGRESO');
      const myAttempt =
        role === 'ESTUDIANTE'
          ? testAttempts.filter((a) => a.studentUserId === user.id).sort((a, b) => b.id - a.id)[0] ?? null
          : null;
      const myRemainingSeconds =
        myAttempt && myAttempt.status === 'EN_PROGRESO' && myAttempt.expiresAt
          ? Math.max(0, Math.ceil((myAttempt.expiresAt.getTime() - nowMs) / 1000))
          : null;
      const alreadySubmitted = Boolean(myAttempt && (myAttempt.status === 'FINALIZADA' || myAttempt.status === 'EXPIRADA'));
      return {
        id: t.id,
        title: t.title,
        gradeId: t.gradeId,
        gradeCode: g?.code ?? '',
        gradeName: g?.name ?? '',
        campusId: t.campusId,
        campusName: cp?.name ?? 'Todas las sedes',
        shift: t.shift,
        targetCourseIds: JSON.parse(t.targetCourseIdsJson || '[]'),
        periodId: t.periodId,
        periodName: p?.name ?? '',
        totalQuestions: t.totalQuestions,
        durationMinutes: t.durationMinutes ?? 60,
        examType: t.examType ?? 'ICFES',
        areaDistribution: JSON.parse(t.areaDistributionJson || '{}'),
        status: t.status,
        attemptsCount: finishedAttempts.length,
        alreadySubmitted,
        myAttemptId: myAttempt?.id ?? null,
        myAttemptStatus: myAttempt?.status ?? null,
        myRemainingSeconds,
        myScore: alreadySubmitted ? myAttempt?.scoreScaled ?? null : null,
        myIcfesGlobalScore: alreadySubmitted ? myAttempt?.icfesGlobalScore ?? null : null,
        createdAt: t.createdAt.toISOString(),
      };
    });

    res.json(mapped);
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar las pruebas diagnósticas.', err);
  }
});

// Preview available questions per ICFES fundamental area for a grade so teachers see the balanced split before creating.
diagnosticsRouter.post(
  '/diagnostic/tests/preview-distribution',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const schema = z.object({
      gradeId: z.number().int().positive(),
      totalQuestions: z.number().int().min(1).max(150),
      adjustToEqualMultiple: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'Parámetros inválidos.');
    try {
      const [gradeRow] = await db.select().from(grades).where(eq(grades.id, parsed.data.gradeId)).limit(1);
      if (!gradeRow) return sendError(res, 404, 'Grado no encontrado.');

      const bankRows = await db
        .select({ id: questionBank.id, area: questionBank.area, subjectArea: subjects.area })
        .from(questionBank)
        .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
        .where(and(eq(questionBank.active, true), eq(questionBank.gradeCode, gradeRow.code)));

      const pool = bankRows.map((q) => ({ id: q.id, area: mapToIcfesArea(q.area || q.subjectArea || 'General') }));
      const availableCounts: Record<string, number> = {};
      for (const q of pool) {
        availableCounts[q.area] = (availableCounts[q.area] ?? 0) + 1;
      }

      const preview = selectIcfesBalancedQuestions(pool, parsed.data.totalQuestions, {
        adjustToEqualMultiple: parsed.data.adjustToEqualMultiple,
      });

      const missingFundamental = ICFES_FUNDAMENTAL_AREAS.map((a) => a.name).filter((name) => !availableCounts[name]);

      res.json({
        gradeCode: gradeRow.code,
        totalAvailable: pool.length,
        availableCounts,
        missingFundamentalAreas: missingFundamental,
        requestedTotal: parsed.data.totalQuestions,
        adjustedTotal: preview.adjustedTotal,
        distribution: preview.distribution,
        isExactEqual: preview.isExactEqual,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo calcular la distribución ICFES.', err);
    }
  }
);

// Create ICFES diagnostic test: balances equitably across ICFES fundamental areas available for the grade + configurable total time.
diagnosticsRouter.post(
  '/diagnostic/tests',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(3),
      gradeId: z.number().int().positive(),
      totalQuestions: z.number().int().min(1).max(150),
      durationMinutes: z.number().int().min(5).max(300).default(60),
      adjustToEqualMultiple: z.boolean().optional().default(true),
      periodId: z.number().int().positive(),
      campusId: z.number().int().positive().nullable().optional(),
      shift: z.string().trim().nullable().optional(),
      targetCourseIds: z.array(z.number().int().positive()).optional().default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, parsed.error.issues[0]?.message || 'Parámetros de prueba inválidos.');

    try {
      const user = req.appUser!;
      const role = normalizeRole(user.role);

      if (role === 'DOCENTE' && user.assignedGradeId && parsed.data.gradeId !== user.assignedGradeId) {
        return sendError(res, 403, 'Solo puedes crear pruebas para tu grado asignado.');
      }
      let effectiveCampusId = parsed.data.campusId ?? null;
      if (role === 'COORDINADOR') {
        if (parsed.data.campusId && parsed.data.campusId !== user.campusId) {
          return sendError(res, 403, 'Solo puedes crear pruebas para tu sede.');
        }
        effectiveCampusId = user.campusId;
      }

      const [gradeRow] = await db.select().from(grades).where(eq(grades.id, parsed.data.gradeId)).limit(1);
      if (!gradeRow) return sendError(res, 404, 'Grado no encontrado.');

      const bankRows = await db
        .select({
          id: questionBank.id,
          area: questionBank.area,
          subjectArea: subjects.area,
          gradeCode: questionBank.gradeCode,
          contextGroupId: questionBank.contextGroupId,
        })
        .from(questionBank)
        .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
        .where(and(eq(questionBank.active, true), eq(questionBank.gradeCode, gradeRow.code)));

      if (bankRows.length === 0) {
        return sendError(res, 400, `No hay preguntas activas en el banco para el grado ${gradeRow.code}°.`);
      }

      const pool = bankRows.map((q) => ({ id: q.id, area: mapToIcfesArea(q.area || q.subjectArea || 'General') }));
      const picked = selectIcfesBalancedQuestions(pool, parsed.data.totalQuestions, {
        adjustToEqualMultiple: parsed.data.adjustToEqualMultiple,
      });

      // Expand any picked ICFES 1+3 question so its sibling questions from the same context stay together
      const selectedIdSet = new Set(picked.selected.map((q) => q.id));
      const pickedCtxIds = new Set(
        bankRows
          .filter((r) => selectedIdSet.has(r.id) && r.contextGroupId)
          .map((r) => r.contextGroupId!)
      );
      if (pickedCtxIds.size > 0) {
        for (const r of bankRows) {
          if (r.contextGroupId && pickedCtxIds.has(r.contextGroupId)) {
            selectedIdSet.add(r.id);
          }
        }
      }
      const expandedRows = bankRows.filter((r) => selectedIdSet.has(r.id));
      const orderedFinalIds = shufflePreservingContextGroups(expandedRows);
      const finalDistribution: Record<string, number> = {};
      for (const r of expandedRows) {
        const area = mapToIcfesArea(r.area || r.subjectArea || 'General');
        finalDistribution[area] = (finalDistribution[area] ?? 0) + 1;
      }

      const [created] = await db
        .insert(diagnosticTests)
        .values({
          title: parsed.data.title,
          gradeId: parsed.data.gradeId,
          campusId: effectiveCampusId,
          shift: parsed.data.shift || null,
          targetCourseIdsJson: JSON.stringify(parsed.data.targetCourseIds),
          periodId: parsed.data.periodId,
          totalQuestions: orderedFinalIds.length,
          durationMinutes: parsed.data.durationMinutes,
          examType: 'ICFES',
          questionIdsJson: JSON.stringify(orderedFinalIds),
          areaDistributionJson: JSON.stringify(finalDistribution),
          status: 'ACTIVA',
          createdBy: user.id,
        })
        .returning();

      await logAudit({
        entityType: 'DIAGNOSTIC_TEST',
        entityId: created.id,
        action: 'CREAR',
        newValue: `${created.title} (ICFES) — ${created.totalQuestions} preg., ${created.durationMinutes} min (${JSON.stringify(picked.distribution)})`,
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.status(201).json({
        ...created,
        areaDistribution: picked.distribution,
        requestedTotal: parsed.data.totalQuestions,
        actualTotal: picked.selected.length,
        isExactEqual: picked.isExactEqual,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo crear la prueba diagnóstica.', err);
    }
  }
);

// Start or RESUME a timed ICFES diagnostic attempt (persisted order + saved answers + authoritative server expiry).
diagnosticsRouter.post('/diagnostic/tests/:id/start', requireAuth, async (req: AuthRequest, res) => {
  const testId = Number(req.params.id);
  if (!testId) return sendError(res, 400, 'ID de prueba inválido.');
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);

    const [test] = await db
      .select()
      .from(diagnosticTests)
      .where(and(eq(diagnosticTests.id, testId), eq(diagnosticTests.active, true)))
      .limit(1);
    if (!test) return sendError(res, 404, 'Prueba no encontrada.');

    const qIds: number[] = JSON.parse(test.questionIdsJson || '[]');
    if (qIds.length === 0) return sendError(res, 400, 'Esta prueba no tiene preguntas cargadas.');

    const fetchQuestionsInOrder = async (orderIds: number[]) => {
      const rows = await db
        .select({
          id: questionBank.id,
          area: questionBank.area,
          subjectArea: subjects.area,
          competency: questionBank.competency,
          component: questionBank.component,
          level: questionBank.level,
          context: questionBank.context,
          contextGroupId: questionBank.contextGroupId,
          imageDataUrl: questionBank.imageDataUrl,
          prompt: questionBank.prompt,
          optionA: questionBank.optionA,
          optionB: questionBank.optionB,
          optionC: questionBank.optionC,
          optionD: questionBank.optionD,
        })
        .from(questionBank)
        .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
        .where(inArray(questionBank.id, orderIds));

      const ctxIds = Array.from(
        new Set(rows.map((r) => r.contextGroupId).filter((id): id is number => Boolean(id)))
      );
      const ctxRows =
        ctxIds.length > 0
          ? await db.select().from(questionContexts).where(inArray(questionContexts.id, ctxIds))
          : [];
      const contextGroups: Record<number, { id: number; title: string; area: string; bodyText: string; images: ContextImage[] }> = {};
      for (const c of ctxRows) {
        contextGroups[c.id] = {
          id: c.id,
          title: c.title,
          area: c.area,
          bodyText: c.bodyText,
          images: safeParseJson<ContextImage[]>(c.imagesJson, []),
        };
      }

      const rowMap = new Map(rows.map((r) => [r.id, r]));
      const questions = orderIds
        .map((id) => rowMap.get(id))
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
        .map((r) => ({ ...r, area: mapToIcfesArea(r.area || r.subjectArea || 'General') }));

      return { questions, contextGroups };
    };

    // Staff preview mode (does not create a student attempt)
    if (role !== 'ESTUDIANTE') {
      if (role === 'COORDINADOR' && test.campusId && test.campusId !== user.campusId) {
        return sendError(res, 403, 'Esta prueba pertenece a otra sede.');
      }
      const metaRows = await db
        .select({ id: questionBank.id, contextGroupId: questionBank.contextGroupId })
        .from(questionBank)
        .where(inArray(questionBank.id, qIds));
      const orderIds = shufflePreservingContextGroups(metaRows);
      const { questions, contextGroups } = await fetchQuestionsInOrder(orderIds);
      return res.json({
        isPreview: true,
        test: {
          id: test.id,
          title: test.title,
          periodId: test.periodId,
          durationMinutes: test.durationMinutes,
          totalQuestions: questions.length,
          areaDistribution: JSON.parse(test.areaDistributionJson || '{}'),
        },
        attemptId: null,
        expiresAt: null,
        remainingSeconds: test.durationMinutes * 60,
        savedAnswers: {},
        contextGroups,
        questions,
      });
    }

    // Student strict scope validation
    const [enr] = await db
      .select({ courseId: enrollments.courseId })
      .from(enrollments)
      .where(and(eq(enrollments.studentUserId, user.id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
      .limit(1);
    if (!enr) return sendError(res, 403, 'No tienes una matrícula activa.');
    const [c] = await db.select().from(courses).where(eq(courses.id, enr.courseId)).limit(1);
    if (!c || c.gradeId !== test.gradeId || (test.campusId && test.campusId !== c.campusId)) {
      return sendError(res, 403, 'Esta prueba no está asignada a tu grado o sede.');
    }
    const targetIds: number[] = JSON.parse(test.targetCourseIdsJson || '[]');
    if (targetIds.length > 0 && !targetIds.includes(c.id)) {
      return sendError(res, 403, 'Esta prueba no está asignada a tu curso.');
    }

    // Check existing attempt for this student & test
    const existingList = await db
      .select()
      .from(diagnosticAttempts)
      .where(and(eq(diagnosticAttempts.testId, test.id), eq(diagnosticAttempts.studentUserId, user.id)))
      .orderBy(desc(diagnosticAttempts.id))
      .limit(1);
    const existing = existingList[0];

    if (existing) {
      if (existing.status === 'FINALIZADA' || existing.status === 'EXPIRADA') {
        return res.json({
          alreadyFinished: true,
          report: await buildAttemptFeedbackPayload(existing.id),
        });
      }
      // Resume IN_PROGRESS attempt! If expired on server, auto-finalize immediately.
      const nowMs = Date.now();
      const expiresMs = existing.expiresAt ? existing.expiresAt.getTime() : nowMs + test.durationMinutes * 60_000;
      if (nowMs >= expiresMs) {
        return res.json({
          alreadyFinished: true,
          expired: true,
          report: await finalizeAttemptRecord(existing.id, undefined, 'EXPIRADA'),
        });
      }
      const orderIds: number[] = JSON.parse(existing.questionOrderJson || '[]');
      const { questions, contextGroups } = await fetchQuestionsInOrder(orderIds.length > 0 ? orderIds : qIds);
      return res.json({
        isPreview: false,
        resumed: true,
        test: {
          id: test.id,
          title: test.title,
          periodId: test.periodId,
          durationMinutes: test.durationMinutes,
          totalQuestions: questions.length,
          areaDistribution: JSON.parse(test.areaDistributionJson || '{}'),
        },
        attemptId: existing.id,
        expiresAt: new Date(expiresMs).toISOString(),
        remainingSeconds: Math.max(0, Math.ceil((expiresMs - nowMs) / 1000)),
        savedAnswers: JSON.parse(existing.savedAnswersJson || '{}'),
        contextGroups,
        questions,
      });
    }

    // Create new resumable IN_PROGRESS attempt keeping ICFES 1+3 context groups contiguous
    const metaRows = await db
      .select({ id: questionBank.id, contextGroupId: questionBank.contextGroupId })
      .from(questionBank)
      .where(inArray(questionBank.id, qIds));
    const shuffledIds = shufflePreservingContextGroups(metaRows);
    const [firstQ] = await db
      .select({ subjectId: questionBank.subjectId })
      .from(questionBank)
      .where(eq(questionBank.id, shuffledIds[0]))
      .limit(1);
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + (test.durationMinutes || 60) * 60_000);

    const [createdAttempt] = await db
      .insert(diagnosticAttempts)
      .values({
        testId: test.id,
        studentUserId: user.id,
        subjectId: firstQ?.subjectId ?? 1,
        courseId: c.id,
        campusId: c.campusId,
        shift: c.shift,
        periodId: test.periodId,
        totalQuestions: shuffledIds.length,
        correctCount: 0,
        scoreScaled: 1.0,
        status: 'EN_PROGRESO',
        startedAt,
        expiresAt,
        questionOrderJson: JSON.stringify(shuffledIds),
        savedAnswersJson: '{}',
      })
      .returning();

    const { questions, contextGroups } = await fetchQuestionsInOrder(shuffledIds);
    res.json({
      isPreview: false,
      resumed: false,
      test: {
        id: test.id,
        title: test.title,
        periodId: test.periodId,
        durationMinutes: test.durationMinutes,
        totalQuestions: questions.length,
        areaDistribution: JSON.parse(test.areaDistributionJson || '{}'),
      },
      attemptId: createdAttempt.id,
      expiresAt: expiresAt.toISOString(),
      remainingSeconds: Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000)),
      savedAnswers: {},
      contextGroups,
      questions,
    });
  } catch (err) {
    sendError(res, 500, 'No se pudo iniciar o retomar la prueba.', err);
  }
});

// Autosave in-progress answers (survives disconnects / closed window / page refresh).
diagnosticsRouter.patch('/diagnostic/attempts/:attemptId/autosave', requireAuth, async (req: AuthRequest, res) => {
  const attemptId = Number(req.params.attemptId);
  const schema = z.object({
    answers: z.record(z.string(), z.enum(['A', 'B', 'C', 'D'])),
  });
  const parsed = schema.safeParse(req.body);
  if (!attemptId || !parsed.success) return sendError(res, 400, 'Datos de autoguardado inválidos.');

  try {
    const user = req.appUser!;
    const [attempt] = await db
      .select()
      .from(diagnosticAttempts)
      .where(eq(diagnosticAttempts.id, attemptId))
      .limit(1);
    if (!attempt) return sendError(res, 404, 'Intento no encontrado.');
    if (attempt.studentUserId !== user.id) {
      return sendError(res, 403, 'No puedes modificar el intento de otro estudiante.');
    }
    if (attempt.status !== 'EN_PROGRESO') {
      return res.json({ alreadyFinished: true, report: await buildAttemptFeedbackPayload(attempt.id) });
    }

    const merged = {
      ...JSON.parse(attempt.savedAnswersJson || '{}'),
      ...parsed.data.answers,
    };

    const nowMs = Date.now();
    if (attempt.expiresAt && nowMs >= attempt.expiresAt.getTime()) {
      const report = await finalizeAttemptRecord(attempt.id, merged, 'EXPIRADA');
      return res.json({ expired: true, alreadyFinished: true, report });
    }

    await db
      .update(diagnosticAttempts)
      .set({ savedAnswersJson: JSON.stringify(merged) })
      .where(eq(diagnosticAttempts.id, attempt.id));

    res.json({
      ok: true,
      savedCount: Object.keys(merged).length,
      remainingSeconds: attempt.expiresAt ? Math.max(0, Math.ceil((attempt.expiresAt.getTime() - nowMs) / 1000)) : null,
    });
  } catch (err) {
    sendError(res, 500, 'No se pudieron guardar las respuestas.', err);
  }
});

// Finish & grade an in-progress attempt with full ICFES scores + feedback + improvement plan.
diagnosticsRouter.post('/diagnostic/attempts/:attemptId/finish', requireAuth, async (req: AuthRequest, res) => {
  const attemptId = Number(req.params.attemptId);
  const schema = z.object({
    answers: z.record(z.string(), z.enum(['A', 'B', 'C', 'D'])).optional(),
    timedOut: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!attemptId || !parsed.success) return sendError(res, 400, 'Datos inválidos al finalizar.');

  try {
    const user = req.appUser!;
    const [attempt] = await db
      .select()
      .from(diagnosticAttempts)
      .where(eq(diagnosticAttempts.id, attemptId))
      .limit(1);
    if (!attempt) return sendError(res, 404, 'Intento no encontrado.');
    if (attempt.studentUserId !== user.id) {
      return sendError(res, 403, 'No puedes finalizar el intento de otro estudiante.');
    }

    const isExpired = Boolean(
      parsed.data.timedOut || (attempt.expiresAt && Date.now() >= attempt.expiresAt.getTime())
    );
    const report = await finalizeAttemptRecord(
      attempt.id,
      parsed.data.answers,
      isExpired ? 'EXPIRADA' : 'FINALIZADA'
    );
    res.json(report);
  } catch (err) {
    sendError(res, 500, 'No se pudo finalizar y calificar la prueba.', err);
  }
});

// View full feedback & improvement plan of a completed attempt (owner student or scoped staff).
diagnosticsRouter.get('/diagnostic/attempts/:attemptId/report', requireAuth, async (req: AuthRequest, res) => {
  const attemptId = Number(req.params.attemptId);
  if (!attemptId) return sendError(res, 400, 'ID de intento inválido.');
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const [attempt] = await db
      .select()
      .from(diagnosticAttempts)
      .where(eq(diagnosticAttempts.id, attemptId))
      .limit(1);
    if (!attempt) return sendError(res, 404, 'Informe no encontrado.');

    if (role === 'ESTUDIANTE' && attempt.studentUserId !== user.id) {
      return sendError(res, 403, 'Solo puedes consultar tu propio informe.');
    }
    if (role === 'COORDINADOR' && user.campusId && attempt.campusId && attempt.campusId !== user.campusId) {
      return sendError(res, 403, 'Este informe pertenece a otra sede.');
    }
    if (role === 'DOCENTE' && user.assignedGradeId) {
      const [c] = await db.select().from(courses).where(eq(courses.id, attempt.courseId)).limit(1);
      if (c && c.gradeId !== user.assignedGradeId) {
        return sendError(res, 403, 'Este informe pertenece a otro grado.');
      }
    }

    res.json(await buildAttemptFeedbackPayload(attemptId));
  } catch (err) {
    sendError(res, 500, 'No se pudo cargar el informe.', err);
  }
});

// Teacher diagnostic report: improvement points across the whole group for a test.
diagnosticsRouter.get(
  '/diagnostic/tests/:id/teacher-report',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const testId = Number(req.params.id);
    if (!testId) return sendError(res, 400, 'ID de prueba inválido.');
    try {
      const user = req.appUser!;
      const role = normalizeRole(user.role);
      const [test] = await db.select().from(diagnosticTests).where(eq(diagnosticTests.id, testId)).limit(1);
      if (!test) return sendError(res, 404, 'Prueba no encontrada.');

      if (role === 'COORDINADOR' && user.campusId && test.campusId && test.campusId !== user.campusId) {
        return sendError(res, 403, 'Esta prueba pertenece a otra sede.');
      }
      if (role === 'DOCENTE' && user.assignedGradeId && test.gradeId !== user.assignedGradeId) {
        return sendError(res, 403, 'Solo puedes consultar el informe de tu grado asignado.');
      }

      const [gradeRow, attempts, allUsers, allCourses] = await Promise.all([
        db.select().from(grades).where(eq(grades.id, test.gradeId)).limit(1).then((r) => r[0]),
        db.select().from(diagnosticAttempts).where(eq(diagnosticAttempts.testId, testId)),
        db.select({ id: users.id, fullName: users.fullName, documentNumber: users.documentNumber }).from(users),
        db.select().from(courses),
      ]);

      const scopedAttempts =
        role === 'COORDINADOR' && user.campusId
          ? attempts.filter((a) => !a.campusId || a.campusId === user.campusId)
          : attempts;

      const finished = scopedAttempts.filter((a) => a.status !== 'EN_PROGRESO');
      const inProgress = scopedAttempts.filter((a) => a.status === 'EN_PROGRESO');
      const attemptIds = finished.map((a) => a.id);

      const ansRows =
        attemptIds.length > 0
          ? await db.select().from(diagnosticAnswers).where(inArray(diagnosticAnswers.attemptId, attemptIds))
          : [];

      const qIds: number[] = JSON.parse(test.questionIdsJson || '[]');
      const qRows =
        qIds.length > 0
          ? await db
              .select({
                id: questionBank.id,
                area: questionBank.area,
                subjectArea: subjects.area,
                dbaText: questionBank.dbaText,
                competency: questionBank.competency,
                component: questionBank.component,
                evidence: questionBank.evidence,
                prompt: questionBank.prompt,
                correctOption: questionBank.correctOption,
              })
              .from(questionBank)
              .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
              .where(inArray(questionBank.id, qIds))
          : [];
      const qMap = new Map(qRows.map((q) => [q.id, q]));

      // Aggregate per area (0..100 + ICFES level)
      const areaAgg = new Map<string, { correct: number; total: number }>();
      const answerItemsForPlan: Array<{
        area: string;
        competency: string;
        component: string;
        dbaText: string;
        evidence: string;
        isCorrect: boolean;
      }> = [];

      for (const a of ansRows) {
        const q = qMap.get(a.questionId);
        if (!q) continue;
        const area = mapToIcfesArea(q.area || q.subjectArea || 'General');
        const cur = areaAgg.get(area) ?? { correct: 0, total: 0 };
        cur.total += 1;
        if (a.isCorrect) cur.correct += 1;
        areaAgg.set(area, cur);
        answerItemsForPlan.push({
          area,
          competency: q.competency || '',
          component: q.component || '',
          dbaText: q.dbaText || '',
          evidence: q.evidence || '',
          isCorrect: a.isCorrect,
        });
      }

      const areaBreakdown = Array.from(areaAgg.entries()).map(([area, counts]) => {
        const score100 = counts.total > 0 ? Math.round((counts.correct / counts.total) * 100) : 0;
        const lvl = getIcfesAreaLevel(area, score100);
        return {
          area,
          correct: counts.correct,
          total: counts.total,
          avgScore100: score100,
          levelCode: lvl.code,
          levelLabel: lvl.label,
          levelColor: lvl.color,
        };
      });

      const questionStats = qRows.map((q) => {
        const qAns = ansRows.filter((a) => a.questionId === q.id);
        const correct = qAns.filter((a) => a.isCorrect).length;
        const counts = { A: 0, B: 0, C: 0, D: 0, N: 0 };
        for (const a of qAns) {
          const opt = a.selectedOption.toUpperCase();
          if (opt === 'A' || opt === 'B' || opt === 'C' || opt === 'D') counts[opt] += 1;
          else counts.N += 1;
        }
        return {
          questionId: q.id,
          area: mapToIcfesArea(q.area || q.subjectArea || 'General'),
          competency: q.competency,
          component: q.component,
          dbaText: q.dbaText,
          prompt: q.prompt,
          correctOption: q.correctOption,
          totalResponses: qAns.length,
          correctCount: correct,
          accuracyPct: qAns.length > 0 ? Math.round((correct / qAns.length) * 100) : 0,
          counts,
        };
      }).sort((a, b) => a.accuracyPct - b.accuracyPct);

      const globalScores = finished.map((a) => {
        if (a.icfesGlobalScore !== null && a.icfesGlobalScore !== undefined) return a.icfesGlobalScore;
        return Math.round(((a.scoreScaled - 1) / 4) * 500);
      });
      const avgGlobalIcfes =
        globalScores.length > 0 ? Math.round(globalScores.reduce((s, v) => s + v, 0) / globalScores.length) : 0;
      const avgScaled5 =
        finished.length > 0
          ? Math.round((finished.reduce((s, a) => s + a.scoreScaled, 0) / finished.length) * 100) / 100
          : 0;

      const levelDist = {
        Bajo: globalScores.filter((s) => s < 220).length,
        Básico: globalScores.filter((s) => s >= 220 && s < 300).length,
        Alto: globalScores.filter((s) => s >= 300 && s < 360).length,
        Superior: globalScores.filter((s) => s >= 360).length,
      };

      const studentRows = scopedAttempts
        .map((a) => {
          const st = allUsers.find((u) => u.id === a.studentUserId);
          const course = allCourses.find((c) => c.id === a.courseId);
          const gScore =
            a.status === 'EN_PROGRESO'
              ? null
              : (a.icfesGlobalScore ?? Math.round(((a.scoreScaled - 1) / 4) * 500));
          let areas: Array<{ area: string; score100: number }> = [];
          try {
            const parsedAreas: unknown = JSON.parse(a.icfesAreaScoresJson || '[]');
            if (Array.isArray(parsedAreas)) {
              areas = parsedAreas.filter(
                (x): x is { area: string; score100: number } =>
                  Boolean(x && typeof x === 'object' && 'area' in x && typeof (x as { score100?: unknown }).score100 === 'number')
              );
            }
          } catch {
            areas = [];
          }
          // Fallback for legacy completed attempts whose icfes_area_scores_json defaulted to '{}'
          if (areas.length === 0 && a.status !== 'EN_PROGRESO') {
            const stAgg = new Map<string, { correct: number; total: number }>();
            for (const ans of ansRows) {
              if (ans.attemptId !== a.id) continue;
              const q = qMap.get(ans.questionId);
              if (!q) continue;
              const areaName = mapToIcfesArea(q.area || q.subjectArea || 'General');
              const cur = stAgg.get(areaName) ?? { correct: 0, total: 0 };
              cur.total += 1;
              if (ans.isCorrect) cur.correct += 1;
              stAgg.set(areaName, cur);
            }
            areas = Array.from(stAgg.entries()).map(([area, counts]) => ({
              area,
              score100: counts.total > 0 ? Math.round((counts.correct / counts.total) * 100) : 0,
            }));
          }
          const weakAreas = areas
            .filter((x) => x.score100 < 60)
            .sort((x, y) => x.score100 - y.score100)
            .map((x) => `${x.area} (${x.score100})`);
          return {
            attemptId: a.id,
            studentName: st?.fullName ?? 'Estudiante',
            documentNumber: st?.documentNumber ?? '',
            courseCode: course?.code ?? '—',
            status: a.status,
            correctCount: a.correctCount,
            totalQuestions: a.totalQuestions,
            scoreScaled: a.status === 'EN_PROGRESO' ? null : a.scoreScaled,
            icfesGlobalScore: gScore,
            weakAreas,
            submittedAt: a.submittedAt.toISOString(),
          };
        })
        .sort((a, b) => (b.icfesGlobalScore ?? -1) - (a.icfesGlobalScore ?? -1));

      res.json({
        test: {
          id: test.id,
          title: test.title,
          gradeCode: gradeRow?.code ?? '',
          totalQuestions: test.totalQuestions,
          durationMinutes: test.durationMinutes,
          areaDistribution: JSON.parse(test.areaDistributionJson || '{}'),
        },
        summary: {
          totalEvaluated: finished.length,
          inProgressCount: inProgress.length,
          expiredCount: finished.filter((a) => a.status === 'EXPIRADA').length,
          avgGlobalIcfes,
          avgGlobalLevel: getIcfesGlobalLevel(avgGlobalIcfes),
          avgScaled5,
          levelDistribution: levelDist,
        },
        areaBreakdown,
        questionStats,
        improvementPlan: generateImprovementPlan(answerItemsForPlan, 'DOCENTE'),
        students: studentRows,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo generar el informe diagnóstico para el docente.', err);
    }
  }
);

// Legacy staff preview GET endpoint kept for compatibility
diagnosticsRouter.get('/diagnostic/tests/:id/take', requireAuth, async (req: AuthRequest, res) => {
  const testId = Number(req.params.id);
  if (!testId) return sendError(res, 400, 'ID de prueba inválido.');
  try {
    const [test] = await db
      .select()
      .from(diagnosticTests)
      .where(and(eq(diagnosticTests.id, testId), eq(diagnosticTests.active, true)))
      .limit(1);
    if (!test) return sendError(res, 404, 'Prueba no encontrada.');
    const qIds: number[] = JSON.parse(test.questionIdsJson || '[]');
    const rows =
      qIds.length > 0
        ? await db
            .select({
              id: questionBank.id,
              area: questionBank.area,
              subjectArea: subjects.area,
              competency: questionBank.competency,
              component: questionBank.component,
              level: questionBank.level,
              context: questionBank.context,
              prompt: questionBank.prompt,
              optionA: questionBank.optionA,
              optionB: questionBank.optionB,
              optionC: questionBank.optionC,
              optionD: questionBank.optionD,
            })
            .from(questionBank)
            .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
            .where(inArray(questionBank.id, qIds))
        : [];
    const shuffled = fisherYatesShuffle(
      rows.map((r) => ({ ...r, area: mapToIcfesArea(r.area || r.subjectArea || 'General') }))
    );
    res.json({
      test: {
        id: test.id,
        title: test.title,
        periodId: test.periodId,
        durationMinutes: test.durationMinutes,
        totalQuestions: shuffled.length,
      },
      questions: shuffled,
    });
  } catch (err) {
    sendError(res, 500, 'No se pudo cargar la prueba.', err);
  }
});

diagnosticsRouter.delete(
  '/diagnostic/tests/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!id) return sendError(res, 400, 'ID inválido.');
    try {
      const user = req.appUser!;
      const [existing] = await db.select().from(diagnosticTests).where(eq(diagnosticTests.id, id)).limit(1);
      if (!existing) return sendError(res, 404, 'Prueba no encontrada.');
      if (normalizeRole(user.role) === 'COORDINADOR' && existing.campusId && existing.campusId !== user.campusId) {
        return sendError(res, 403, 'Solo puedes eliminar pruebas de tu sede.');
      }
      if (normalizeRole(user.role) === 'DOCENTE' && user.assignedGradeId && existing.gradeId !== user.assignedGradeId) {
        return sendError(res, 403, 'Solo puedes eliminar pruebas de tu grado.');
      }
      await db.update(diagnosticTests).set({ active: false, status: 'CERRADA', updatedAt: new Date() }).where(eq(diagnosticTests.id, id));
      await logAudit({
        entityType: 'DIAGNOSTIC_TEST',
        entityId: id,
        action: 'ELIMINAR',
        previousValue: existing.title,
        newValue: 'Inactiva',
        performedBy: user.id,
        performedByEmail: user.email,
      });
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 500, 'No se pudo eliminar la prueba.', err);
    }
  }
);

diagnosticsRouter.post('/diagnostic/submit', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    testId: z.number().int().positive().optional(),
    subjectId: z.number().int().positive().optional(),
    courseId: z.number().int().positive().optional(),
    periodId: z.number().int().positive(),
    answers: z.array(z.object({ questionId: z.number().int().positive(), selectedOption: z.enum(['A', 'B', 'C', 'D']) })).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Respuestas diagnósticas inválidas.');

  try {
    const user = req.appUser!;
    let courseId = parsed.data.courseId;
    if (!courseId || normalizeRole(user.role) === 'ESTUDIANTE') {
      const [enr] = await db
        .select()
        .from(enrollments)
        .where(and(eq(enrollments.studentUserId, user.id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        .limit(1);
      courseId = enr?.courseId;
    }
    if (!courseId) {
      const [firstCourse] = await db.select().from(courses).where(eq(courses.active, true)).limit(1);
      courseId = firstCourse?.id ?? 1;
    }

    const [courseRow] = await db.select().from(courses).where(eq(courses.id, courseId)).limit(1);
    const qIds = parsed.data.answers.map((a) => a.questionId);
    const qs = await db
      .select({
        id: questionBank.id,
        subjectId: questionBank.subjectId,
        area: questionBank.area,
        subjectArea: subjects.area,
        competency: questionBank.competency,
        component: questionBank.component,
        dbaText: questionBank.dbaText,
        evidence: questionBank.evidence,
        correctOption: questionBank.correctOption,
        explanation: questionBank.explanation,
      })
      .from(questionBank)
      .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
      .where(inArray(questionBank.id, qIds));

    const evaluated = parsed.data.answers.map((a) => {
      const q = qs.find((x) => x.id === a.questionId);
      const isCorrect = Boolean(q && q.correctOption === a.selectedOption);
      return {
        questionId: a.questionId,
        selectedOption: a.selectedOption,
        isCorrect,
        correctOption: q?.correctOption,
        explanation: q?.explanation,
        competency: q?.competency || '',
        component: q?.component || '',
        dbaText: q?.dbaText || '',
        evidence: q?.evidence || '',
        area: mapToIcfesArea(q?.area || q?.subjectArea || 'General'),
      };
    });

    const icfes = computeIcfesScores(evaluated.map((e) => ({ area: e.area, isCorrect: e.isCorrect })));
    const plan = generateImprovementPlan(evaluated, 'ESTUDIANTE');
    const resolvedSubjectId = parsed.data.subjectId || qs[0]?.subjectId || 1;

    const [attempt] = await db
      .insert(diagnosticAttempts)
      .values({
        testId: parsed.data.testId ?? null,
        studentUserId: user.id,
        subjectId: resolvedSubjectId,
        courseId,
        campusId: courseRow?.campusId ?? user.campusId ?? null,
        shift: courseRow?.shift ?? user.shift ?? 'Mañana',
        periodId: parsed.data.periodId,
        totalQuestions: evaluated.length,
        correctCount: icfes.correctCount,
        scoreScaled: icfes.scoreScaled5,
        status: 'FINALIZADA',
        questionOrderJson: JSON.stringify(qIds),
        icfesGlobalScore: icfes.globalScore,
        icfesAreaScoresJson: JSON.stringify(icfes.areaScores),
        improvementPlanJson: JSON.stringify(plan),
      })
      .returning();

    await db.insert(diagnosticAnswers).values(
      evaluated.map((ev) => ({
        attemptId: attempt.id,
        questionId: ev.questionId,
        selectedOption: ev.selectedOption,
        isCorrect: ev.isCorrect,
      }))
    );

    res.status(201).json(await buildAttemptFeedbackPayload(attempt.id));
  } catch (err) {
    sendError(res, 500, 'No se pudo calificar la prueba diagnóstica.', err);
  }
});

// ---------- REPORTS & ANALYTICS (STRICT RBAC + 3-COURSE CAP FOR COORDINADOR) ----------

async function handleAnalytics(req: AuthRequest, res: Response) {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);

    const campusId = Number(req.query.campusId || 0) || undefined;
    const gradeId = Number(req.query.gradeId || 0) || undefined;
    const courseId = Number(req.query.courseId || 0) || undefined;
    const courseIdsRaw = String(req.query.courseIds || '').trim();
    const courseIds = courseIdsRaw
      ? courseIdsRaw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0)
      : undefined;
    const shift = String(req.query.shift || '').trim() || undefined;
    const studentUserId = Number(req.query.studentId || 0) || undefined;
    const subjectId = Number(req.query.subjectId || 0) || undefined;
    const testId = Number(req.query.testId || 0) || undefined;

    // Strict server-side scope checks (never allow URL param tampering!)
    if (role === 'ESTUDIANTE' && studentUserId && studentUserId !== user.id) {
      return sendError(res, 403, 'Solo puedes consultar tus propios resultados.');
    }
    if (role === 'COORDINADOR') {
      if (campusId && user.campusId && campusId !== user.campusId) {
        return sendError(res, 403, 'No tienes acceso a informes de otras sedes.');
      }
      if (courseIds && courseIds.length > COORDINATOR_MAX_COMPARISON_COURSES) {
        return sendError(res, 400, `El Coordinador puede comparar máximo ${COORDINATOR_MAX_COMPARISON_COURSES} cursos al mismo tiempo.`);
      }
    }
    if (role === 'DOCENTE') {
      if (gradeId && user.assignedGradeId && gradeId !== user.assignedGradeId) {
        return sendError(res, 403, 'Solo puedes consultar resultados de tu grado asignado.');
      }
      if (campusId && user.campusId && campusId !== user.campusId) {
        return sendError(res, 403, 'No tienes acceso a otras sedes.');
      }
    }

    const data = await getDiagnosticWeaknessAnalytics({
      campusId,
      gradeId,
      courseId,
      courseIds,
      shift,
      studentUserId,
      subjectId,
      testId,
      allowedStudentUserId: role === 'ESTUDIANTE' ? user.id : undefined,
      allowedCampusId: role === 'COORDINADOR' || (role === 'DOCENTE' && user.campusId) ? (user.campusId ?? undefined) : undefined,
      allowedGradeId: role === 'DOCENTE' ? (user.assignedGradeId ?? undefined) : undefined,
    });

    res.json(data);
  } catch (err) {
    sendError(res, 500, 'Error consultando estadísticas e informes.', err);
  }
}

diagnosticsRouter.get('/diagnostic/analytics', requireAuth, handleAnalytics);
diagnosticsRouter.get('/reports/analytics', requireAuth, handleAnalytics);

// ---------- PROMEDIOS EXTERNOS ----------

diagnosticsRouter.get('/external-averages', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const rows = await db.select().from(externalAverages).where(eq(externalAverages.active, true)).orderBy(desc(externalAverages.examDate));
    const scoped = rows.filter((r) => {
      if (role === 'RECTOR') return true;
      if (role === 'COORDINADOR' || role === 'DOCENTE') {
        return !r.campusId || !user.campusId || r.campusId === user.campusId;
      }
      return r.scopeType === 'ESTUDIANTE' && r.studentUserId === user.id;
    });
    res.json(
      scoped.map((r) => ({
        ...r,
        normalizedScore5: Math.round((r.averageScore / (r.scaleMax || 5)) * 5 * 100) / 100,
      }))
    );
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar los promedios externos.', err);
  }
});

const externalAvgSchema = z.object({
  label: z.string().trim().min(2),
  scopeType: z.enum(['GRADO', 'CURSO', 'SEDE', 'JORNADA', 'ESTUDIANTE']),
  gradeCode: z.string().trim().nullable().optional(),
  courseCode: z.string().trim().nullable().optional(),
  campusId: z.number().int().positive().nullable().optional(),
  shift: z.string().trim().nullable().optional(),
  studentUserId: z.number().int().positive().nullable().optional(),
  area: z.string().trim().optional().default('GLOBAL'),
  averageScore: z.number().min(0).max(500),
  scaleMax: z.number().min(1).max(500).optional().default(5),
  examDate: z.string().min(8),
  notes: z.string().optional().default(''),
});

diagnosticsRouter.post(
  '/external-averages',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    const parsed = externalAvgSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos inválidos.');
    try {
      const user = req.appUser!;
      if (parsed.data.averageScore > parsed.data.scaleMax) {
        return sendError(res, 400, 'El promedio externo no puede superar la escala máxima.');
      }
      let effectiveCampusId = parsed.data.campusId ?? null;
      if (normalizeRole(user.role) === 'COORDINADOR') {
        if (parsed.data.campusId && parsed.data.campusId !== user.campusId) {
          return sendError(res, 403, 'Solo puedes registrar promedios externos de tu sede.');
        }
        effectiveCampusId = user.campusId;
      }

      const [created] = await db
        .insert(externalAverages)
        .values({
          ...parsed.data,
          campusId: effectiveCampusId,
          createdBy: user.email,
        })
        .returning();

      await logAudit({
        entityType: 'EXTERNAL_AVERAGE',
        entityId: created.id,
        action: 'CREAR',
        newValue: `${created.label} (${created.scopeType}: ${created.averageScore}/${created.scaleMax})`,
        performedBy: user.id,
        performedByEmail: user.email,
      });
      res.status(201).json(created);
    } catch (err) {
      sendError(res, 500, 'No se pudo registrar el promedio externo.', err);
    }
  }
);

diagnosticsRouter.delete(
  '/external-averages/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!id) return sendError(res, 400, 'ID inválido.');
    try {
      const [existing] = await db.select().from(externalAverages).where(eq(externalAverages.id, id)).limit(1);
      if (!existing) return sendError(res, 404, 'Registro no encontrado.');
      if (normalizeRole(req.appUser!.role) === 'COORDINADOR' && existing.campusId && existing.campusId !== req.appUser!.campusId) {
        return sendError(res, 403, 'No tienes permiso para eliminar registros de otra sede.');
      }
      await db.update(externalAverages).set({ active: false }).where(eq(externalAverages.id, id));
      res.json({ ok: true });
    } catch (err) {
      sendError(res, 500, 'No se pudo eliminar el promedio externo.', err);
    }
  }
);

// ---------- CSV TEMPLATES, STRICT ALL-OR-NOTHING IMPORTS & EXPORTS ----------

diagnosticsRouter.get('/csv/template/:type', requireAuth, (req: AuthRequest, res) => {
  const type = String(req.params.type);
  const role = normalizeRole(req.appUser!.role);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');

  if (type === 'questions') {
    if (!['RECTOR', 'COORDINADOR', 'DOCENTE'].includes(role)) {
      return sendError(res, 403, 'No tienes permisos para descargar esta plantilla.');
    }
    const csv = toCsv([...QUESTION_CSV_HEADERS], [
      ['7', 'Matemáticas', 'DBA-MAT-7-01: Comprende operaciones con números racionales', 'Resolución de problemas', 'Numérico-variacional', 'Medio', 'Resuelve situaciones con enteros y racionales', 'En un experimento escolar en Melgar', '¿Cuál es el resultado de (-8) + 15?', '7', '-7', '23', '-23', 'A'],
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla_banco_preguntas.csv"');
    res.send('\uFEFF' + csv);
    return;
  }
  if (type === 'students') {
    if (!['RECTOR', 'COORDINADOR'].includes(role)) {
      return sendError(res, 403, 'Solo Rector o Coordinador pueden descargar esta plantilla.');
    }
    const csv = toCsv([...STUDENT_CSV_HEADERS], [
      ['Ana Lucía', 'Martínez López', '1057690001', '7', '703', 'Sede Principal', 'Mañana', 'ClaveSegura2026'],
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla_estudiantes.csv"');
    res.send('\uFEFF' + csv);
    return;
  }
  if (type === 'teachers') {
    if (role !== 'RECTOR') {
      return sendError(res, 403, 'Solo el Rector puede descargar la plantilla de docentes.');
    }
    const csv = toCsv([...TEACHER_CSV_HEADERS], [
      ['Jorge Andrés', 'Castañeda Ruiz', '74220190', 'ClaveDocente2026', '703', 'Sede Principal', 'Mañana'],
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla_docentes.csv"');
    res.send('\uFEFF' + csv);
    return;
  }
  if (type === 'coordinators') {
    if (role !== 'RECTOR') {
      return sendError(res, 403, 'Solo el Rector puede descargar la plantilla de coordinadores.');
    }
    const csv = toCsv([...COORDINATOR_CSV_HEADERS], [
      ['Claudia Patricia', 'Osorio Díaz', '52330991', 'ClaveCoord2026', 'Sede Principal'],
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla_coordinadores.csv"');
    res.send('\uFEFF' + csv);
    return;
  }
  if (type === 'courses') {
    if (role !== 'RECTOR') {
      return sendError(res, 403, 'Solo el Rector puede descargar la plantilla de cursos.');
    }
    const csv = toCsv([...COURSE_CSV_HEADERS], [
      ['Sede Principal', '7', '706', 'Séptimo 706', 'Tarde', '2026', '35'],
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla_cursos.csv"');
    res.send('\uFEFF' + csv);
    return;
  }
  if (type === 'subjects') {
    if (role !== 'RECTOR') {
      return sendError(res, 403, 'Solo el Rector puede descargar la plantilla de materias.');
    }
    const csv = toCsv([...SUBJECT_CSV_HEADERS], [
      ['FIS-7', 'Física Aplicada', 'Ciencias Naturales', 'Fundamentos de mecánica y medición'],
    ]);
    res.setHeader('Content-Disposition', 'attachment; filename="plantilla_materias.csv"');
    res.send('\uFEFF' + csv);
    return;
  }
  sendError(res, 404, 'Plantilla no encontrada.');
});

// All-or-nothing strict import: Questions (exact 14 columns)
diagnosticsRouter.post(
  '/csv/import/questions',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const csvText = String(req.body?.csvText ?? '');
    const parsed = parseQuestionsCsv(csvText);
    const errors = [...parsed.errors];
    try {
      const existingQs = await db.select({ prompt: questionBank.prompt, gradeCode: questionBank.gradeCode }).from(questionBank).where(eq(questionBank.active, true));
      const existingKeys = new Set(existingQs.map((q) => `${q.gradeCode}|${q.prompt.trim().toLowerCase()}`));

      for (const r of parsed.rows) {
        const key = `${r.gradeCode}|${r.prompt.trim().toLowerCase()}`;
        if (existingKeys.has(key)) {
          errors.push({ row: r.rowNumber, field: 'pregunta', message: 'Ya existe una pregunta idéntica para ese grado en el banco.' });
        }
      }

      if (errors.length > 0 || parsed.rows.length === 0) {
        return res.status(400).json({ imported: 0, errors, totalLines: parsed.totalLines, rejectedAll: true });
      }

      for (const r of parsed.rows) {
        const subjectId = await resolveSubjectForArea(r.area);
        await db.insert(questionBank).values({
          subjectId,
          gradeCode: r.gradeCode,
          area: r.area,
          dbaText: r.dbaText,
          competency: r.competency,
          component: r.component,
          level: r.level,
          difficulty: difficultyFromLevel(r.level),
          evidence: r.evidence,
          context: r.context,
          prompt: r.prompt,
          optionA: r.optionA,
          optionB: r.optionB,
          optionC: r.optionC,
          optionD: r.optionD,
          correctOption: r.correctOption,
          updatedBy: req.appUser!.email,
        });
      }

      await logAudit({
        entityType: 'CSV_IMPORT_QUESTIONS',
        entityId: String(Date.now()),
        action: 'IMPORTACION_CSV',
        newValue: `${parsed.rows.length} preguntas cargadas (validación estricta aprobada).`,
        performedBy: req.appUser!.id,
        performedByEmail: req.appUser!.email,
      });
      res.json({ imported: parsed.rows.length, errors: [], totalLines: parsed.totalLines });
    } catch (err) {
      sendError(res, 500, 'Error importando banco de preguntas.', err);
    }
  }
);

// All-or-nothing strict import: Students
diagnosticsRouter.post(
  '/csv/import/students',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    const csvText = String(req.body?.csvText ?? '');
    const parsed = parseStudentsCsv(csvText);
    const errors = [...parsed.errors];
    const actor = req.appUser!;

    try {
      const [allCourses, allCampuses, allGrades, existingUsers] = await Promise.all([
        db.select().from(courses).where(eq(courses.active, true)),
        db.select().from(campuses).where(eq(campuses.active, true)),
        db.select().from(grades).where(eq(grades.active, true)),
        db.select({ documentNumber: users.documentNumber }).from(users),
      ]);
      const existingDocs = new Set(existingUsers.map((u) => u.documentNumber));

      const resolved: Array<{ row: typeof parsed.rows[number]; courseId: number; campusId: number }> = [];
      for (const r of parsed.rows) {
        if (existingDocs.has(r.documentNumber)) {
          errors.push({ row: r.rowNumber, field: 'documento', message: `El documento "${r.documentNumber}" ya existe en el sistema.` });
          continue;
        }
        const campus = allCampuses.find((c) => c.name.toLowerCase() === r.campusName.toLowerCase());
        if (!campus) {
          errors.push({ row: r.rowNumber, field: 'sede', message: `La sede "${r.campusName}" no existe.` });
          continue;
        }
        if (normalizeRole(actor.role) === 'COORDINADOR' && campus.id !== actor.campusId) {
          errors.push({ row: r.rowNumber, field: 'sede', message: `No puedes cargar estudiantes en una sede distinta a la tuya.` });
          continue;
        }
        const grade = allGrades.find((g) => g.code === r.gradeCode);
        if (!grade) {
          errors.push({ row: r.rowNumber, field: 'grado', message: `El grado "${r.gradeCode}" no existe.` });
          continue;
        }
        const course = allCourses.find((c) => c.code === r.courseCode && c.campusId === campus.id);
        if (!course) {
          errors.push({ row: r.rowNumber, field: 'curso', message: `El curso "${r.courseCode}" no existe en la sede "${r.campusName}".` });
          continue;
        }
        resolved.push({ row: r, courseId: course.id, campusId: campus.id });
      }

      if (errors.length > 0 || resolved.length === 0) {
        return res.status(400).json({ imported: 0, errors, totalLines: parsed.totalLines, rejectedAll: true });
      }

      for (const item of resolved) {
        const r = item.row;
        const fullName = `${r.firstName} ${r.lastName}`.trim();
        const email = `est.${r.documentNumber}@gabrielamistral.edu.co`.toLowerCase();
        const [created] = await db
          .insert(users)
          .values({
            uid: `csv-est-${r.documentNumber}-${Date.now()}`,
            email,
            firstName: r.firstName,
            lastName: r.lastName,
            fullName,
            documentNumber: r.documentNumber,
            role: 'ESTUDIANTE',
            campusId: item.campusId,
            shift: r.shift,
            passwordHash: hashPassword(r.password),
            mustChangePassword: true,
            updatedBy: actor.email,
          })
          .returning();
        await db.insert(enrollments).values({
          studentUserId: created.id,
          courseId: item.courseId,
          academicYear: 2026,
          status: 'ACTIVA',
          enrolledAt: new Date().toISOString().slice(0, 10),
          updatedBy: actor.email,
        });
      }

      await logAudit({
        entityType: 'CSV_IMPORT_STUDENTS',
        entityId: String(Date.now()),
        action: 'IMPORTACION_CSV',
        newValue: `${resolved.length} estudiantes creados con clave cifrada (scrypt).`,
        performedBy: actor.id,
        performedByEmail: actor.email,
      });
      res.json({ imported: resolved.length, errors: [], totalLines: parsed.totalLines });
    } catch (err) {
      sendError(res, 500, 'Error importando estudiantes por CSV.', err);
    }
  }
);

// All-or-nothing strict import: Teachers (Rector ONLY)
diagnosticsRouter.post(
  '/csv/import/teachers',
  requireAuth,
  requireRoles('RECTOR'),
  async (req: AuthRequest, res) => {
    const csvText = String(req.body?.csvText ?? '');
    const parsed = parseTeachersCsv(csvText);
    const errors = [...parsed.errors];
    const actor = req.appUser!;

    try {
      const [allCampuses, allGrades, allCourses, existingUsers] = await Promise.all([
        db.select().from(campuses).where(eq(campuses.active, true)),
        db.select().from(grades).where(eq(grades.active, true)),
        db.select().from(courses).where(eq(courses.active, true)),
        db.select({ documentNumber: users.documentNumber }).from(users),
      ]);
      const existingDocs = new Set(existingUsers.map((u) => u.documentNumber));

      const resolved: Array<{
        row: typeof parsed.rows[number];
        courseId: number | null;
        gradeId: number | null;
        campusId: number;
      }> = [];
      for (const r of parsed.rows) {
        if (existingDocs.has(r.documentNumber)) {
          errors.push({ row: r.rowNumber, field: 'documento', message: `El documento "${r.documentNumber}" ya existe.` });
          continue;
        }
        const campus = allCampuses.find((c) => c.name.toLowerCase() === r.campusName.toLowerCase());
        if (!campus) {
          errors.push({ row: r.rowNumber, field: 'sede', message: `La sede "${r.campusName}" no existe.` });
          continue;
        }
        let courseId: number | null = null;
        let gradeId: number | null = null;
        if (r.assignedCourseCode) {
          const course = allCourses.find(
            (c) => c.code.toLowerCase() === r.assignedCourseCode.toLowerCase()
          );
          if (!course) {
            errors.push({
              row: r.rowNumber,
              field: 'curso_asignado',
              message: `El curso "${r.assignedCourseCode}" no existe o está inactivo.`,
            });
            continue;
          }
          courseId = course.id;
          gradeId = course.gradeId;
        } else if (r.assignedGradeCode) {
          const grade = allGrades.find((g) => g.code === r.assignedGradeCode);
          if (!grade) {
            errors.push({ row: r.rowNumber, field: 'grado_asignado', message: `El grado "${r.assignedGradeCode}" no existe.` });
            continue;
          }
          gradeId = grade.id;
        }
        resolved.push({ row: r, courseId, gradeId, campusId: campus.id });
      }

      if (errors.length > 0 || resolved.length === 0) {
        return res.status(400).json({ imported: 0, errors, totalLines: parsed.totalLines, rejectedAll: true });
      }

      for (const item of resolved) {
        const r = item.row;
        const fullName = `${r.firstName} ${r.lastName}`.trim();
        await db.insert(users).values({
          uid: `csv-doc-${r.documentNumber}-${Date.now()}`,
          email: `doc.${r.documentNumber}@gabrielamistral.edu.co`.toLowerCase(),
          firstName: r.firstName,
          lastName: r.lastName,
          fullName,
          documentNumber: r.documentNumber,
          role: 'DOCENTE',
          campusId: item.campusId,
          shift: r.shift,
          assignedCourseId: item.courseId,
          assignedGradeId: item.gradeId,
          passwordHash: hashPassword(r.password),
          mustChangePassword: true,
          updatedBy: actor.email,
        });
      }

      await logAudit({
        entityType: 'CSV_IMPORT_TEACHERS',
        entityId: String(Date.now()),
        action: 'IMPORTACION_CSV',
        newValue: `${resolved.length} docentes creados con clave cifrada.`,
        performedBy: actor.id,
        performedByEmail: actor.email,
      });
      res.json({ imported: resolved.length, errors: [], totalLines: parsed.totalLines });
    } catch (err) {
      sendError(res, 500, 'Error importando docentes por CSV.', err);
    }
  }
);

// All-or-nothing strict import: Coordinators (Rector ONLY)
diagnosticsRouter.post(
  '/csv/import/coordinators',
  requireAuth,
  requireRoles('RECTOR'),
  async (req: AuthRequest, res) => {
    const csvText = String(req.body?.csvText ?? '');
    const parsed = parseCoordinatorsCsv(csvText);
    const errors = [...parsed.errors];
    const actor = req.appUser!;

    try {
      const [allCampuses, existingUsers] = await Promise.all([
        db.select().from(campuses).where(eq(campuses.active, true)),
        db.select({ documentNumber: users.documentNumber }).from(users),
      ]);
      const existingDocs = new Set(existingUsers.map((u) => u.documentNumber));

      const resolved: Array<{ row: typeof parsed.rows[number]; campusId: number }> = [];
      for (const r of parsed.rows) {
        if (existingDocs.has(r.documentNumber)) {
          errors.push({ row: r.rowNumber, field: 'documento', message: `El documento "${r.documentNumber}" ya existe.` });
          continue;
        }
        const campus = allCampuses.find((c) => c.name.toLowerCase() === r.campusName.toLowerCase());
        if (!campus) {
          errors.push({ row: r.rowNumber, field: 'sede', message: `La sede "${r.campusName}" no existe.` });
          continue;
        }
        resolved.push({ row: r, campusId: campus.id });
      }

      if (errors.length > 0 || resolved.length === 0) {
        return res.status(400).json({ imported: 0, errors, totalLines: parsed.totalLines, rejectedAll: true });
      }

      for (const item of resolved) {
        const r = item.row;
        const fullName = `${r.firstName} ${r.lastName}`.trim();
        await db.insert(users).values({
          uid: `csv-coord-${r.documentNumber}-${Date.now()}`,
          email: `coord.${r.documentNumber}@gabrielamistral.edu.co`.toLowerCase(),
          firstName: r.firstName,
          lastName: r.lastName,
          fullName,
          documentNumber: r.documentNumber,
          role: 'COORDINADOR',
          campusId: item.campusId,
          shift: 'Mañana',
          passwordHash: hashPassword(r.password),
          mustChangePassword: true,
          updatedBy: actor.email,
        });
      }

      await logAudit({
        entityType: 'CSV_IMPORT_COORDINATORS',
        entityId: String(Date.now()),
        action: 'IMPORTACION_CSV',
        newValue: `${resolved.length} coordinadores creados con clave cifrada.`,
        performedBy: actor.id,
        performedByEmail: actor.email,
      });
      res.json({ imported: resolved.length, errors: [], totalLines: parsed.totalLines });
    } catch (err) {
      sendError(res, 500, 'Error importando coordinadores por CSV.', err);
    }
  }
);

// Exports (NEVER export passwords!)
diagnosticsRouter.get(
  '/csv/export/questions',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (_req, res) => {
    try {
      const rows = await db
        .select({
          gradeCode: questionBank.gradeCode,
          area: questionBank.area,
          subjectArea: subjects.area,
          dbaText: questionBank.dbaText,
          dbaCode: dbaCatalog.dbaCode,
          dbaStatement: dbaCatalog.statement,
          competency: questionBank.competency,
          component: questionBank.component,
          level: questionBank.level,
          evidence: questionBank.evidence,
          context: questionBank.context,
          prompt: questionBank.prompt,
          optionA: questionBank.optionA,
          optionB: questionBank.optionB,
          optionC: questionBank.optionC,
          optionD: questionBank.optionD,
          correctOption: questionBank.correctOption,
        })
        .from(questionBank)
        .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
        .leftJoin(dbaCatalog, eq(questionBank.dbaId, dbaCatalog.id))
        .where(eq(questionBank.active, true));

      const csv = toCsv(
        [...QUESTION_CSV_HEADERS],
        rows.map((r) => [
          r.gradeCode,
          r.area || r.subjectArea,
          r.dbaText || (r.dbaCode ? `${r.dbaCode}: ${r.dbaStatement ?? ''}` : ''),
          r.competency,
          r.component,
          r.level,
          r.evidence,
          r.context,
          r.prompt,
          r.optionA,
          r.optionB,
          r.optionC,
          r.optionD,
          r.correctOption,
        ])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="banco_preguntas_14col.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      sendError(res, 500, 'No se pudo exportar el banco de preguntas.', err);
    }
  }
);

diagnosticsRouter.get(
  '/csv/export/students',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    try {
      const actor = req.appUser!;
      const [allUsers, allEnr, allCourses, allGrades, allCampuses] = await Promise.all([
        db.select().from(users).where(and(eq(users.role, 'ESTUDIANTE'), eq(users.active, true))),
        db.select().from(enrollments).where(and(eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true))),
        db.select().from(courses),
        db.select().from(grades),
        db.select().from(campuses),
      ]);
      const scoped = isRector(actor) ? allUsers : allUsers.filter((u) => u.campusId === actor.campusId);
      const csv = toCsv(
        ['nombres', 'apellidos', 'documento', 'grado', 'curso', 'sede', 'jornada'],
        scoped.map((u) => {
          const enr = allEnr.find((e) => e.studentUserId === u.id);
          const course = enr ? allCourses.find((c) => c.id === enr.courseId) : null;
          const grade = course ? allGrades.find((g) => g.id === course.gradeId) : null;
          const campus = allCampuses.find((c) => c.id === (course?.campusId ?? u.campusId));
          return [u.firstName, u.lastName, u.documentNumber, grade?.code ?? '', course?.code ?? '', campus?.name ?? '', course?.shift ?? u.shift];
        })
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="estudiantes_sin_clave.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      sendError(res, 500, 'No se pudo exportar estudiantes.', err);
    }
  }
);

diagnosticsRouter.get(
  '/csv/export/teachers',
  requireAuth,
  requireRoles('RECTOR'),
  async (_req, res) => {
    try {
      const [allUsers, allCourses, allCampuses] = await Promise.all([
        db.select().from(users).where(and(eq(users.role, 'DOCENTE'), eq(users.active, true))),
        db.select().from(courses),
        db.select().from(campuses),
      ]);
      const csv = toCsv(
        ['nombres', 'apellidos', 'documento', 'curso_asignado', 'sede', 'jornada'],
        allUsers.map((u) => [
          u.firstName,
          u.lastName,
          u.documentNumber,
          allCourses.find((c) => c.id === u.assignedCourseId)?.code ?? '',
          allCampuses.find((c) => c.id === u.campusId)?.name ?? '',
          u.shift,
        ])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="docentes_sin_clave.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      sendError(res, 500, 'No se pudo exportar docentes.', err);
    }
  }
);

diagnosticsRouter.get(
  '/csv/export/coordinators',
  requireAuth,
  requireRoles('RECTOR'),
  async (_req, res) => {
    try {
      const [allUsers, allCampuses] = await Promise.all([
        db.select().from(users).where(and(eq(users.role, 'COORDINADOR'), eq(users.active, true))),
        db.select().from(campuses),
      ]);
      const csv = toCsv(
        ['nombres', 'apellidos', 'documento', 'sede'],
        allUsers.map((u) => [
          u.firstName,
          u.lastName,
          u.documentNumber,
          allCampuses.find((c) => c.id === u.campusId)?.name ?? '',
        ])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="coordinadores_sin_clave.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      sendError(res, 500, 'No se pudo exportar coordinadores.', err);
    }
  }
);

// All-or-nothing strict import: Courses (Rector ONLY)
diagnosticsRouter.post(
  '/csv/import/courses',
  requireAuth,
  requireRoles('RECTOR'),
  async (req: AuthRequest, res) => {
    const csvText = String(req.body?.csvText ?? '');
    const parsed = parseCoursesCsv(csvText);
    const errors = [...parsed.errors];
    const actor = req.appUser!;

    try {
      const [allCampuses, allGrades, existingCourses] = await Promise.all([
        db.select().from(campuses).where(eq(campuses.active, true)),
        db.select().from(grades).where(eq(grades.active, true)),
        db.select().from(courses).where(eq(courses.active, true)),
      ]);
      const existingKeys = new Set(
        existingCourses.map((c) => `${c.campusId}|${c.code.trim().toLowerCase()}|${c.shift.trim().toLowerCase()}|${c.academicYear}`)
      );

      const resolved: Array<{ row: typeof parsed.rows[number]; campusId: number; gradeId: number }> = [];
      for (const r of parsed.rows) {
        const campus = allCampuses.find((c) => c.name.toLowerCase() === r.campusName.toLowerCase());
        if (!campus) {
          errors.push({ row: r.rowNumber, field: 'sede', message: `La sede "${r.campusName}" no existe o está inactiva.` });
          continue;
        }
        const grade = allGrades.find((g) => g.code.toLowerCase() === r.gradeCode.toLowerCase());
        if (!grade) {
          errors.push({ row: r.rowNumber, field: 'grado', message: `El grado "${r.gradeCode}" no existe.` });
          continue;
        }
        const key = `${campus.id}|${r.code.toLowerCase()}|${r.shift.toLowerCase()}|${r.academicYear}`;
        if (existingKeys.has(key)) {
          errors.push({ row: r.rowNumber, field: 'codigo', message: `El curso "${r.code}" ya existe en ${r.campusName} (${r.shift}, ${r.academicYear}).` });
          continue;
        }
        resolved.push({ row: r, campusId: campus.id, gradeId: grade.id });
      }

      if (errors.length > 0 || resolved.length === 0) {
        return res.status(400).json({ imported: 0, errors, totalLines: parsed.totalLines, rejectedAll: true });
      }

      for (const item of resolved) {
        await db.insert(courses).values({
          campusId: item.campusId,
          gradeId: item.gradeId,
          code: item.row.code.toUpperCase(),
          name: item.row.name,
          shift: item.row.shift,
          academicYear: item.row.academicYear,
          capacity: item.row.capacity,
          updatedBy: actor.email,
        });
      }

      await logAudit({
        entityType: 'CSV_IMPORT_COURSES',
        entityId: String(Date.now()),
        action: 'IMPORTACION_CSV',
        newValue: `${resolved.length} cursos cargados desde CSV.`,
        performedBy: actor.id,
        performedByEmail: actor.email,
      });
      res.json({ imported: resolved.length, errors: [], totalLines: parsed.totalLines });
    } catch (err) {
      sendError(res, 500, 'Error importando cursos por CSV.', err);
    }
  }
);

// All-or-nothing strict import: Subjects (Rector ONLY)
diagnosticsRouter.post(
  '/csv/import/subjects',
  requireAuth,
  requireRoles('RECTOR'),
  async (req: AuthRequest, res) => {
    const csvText = String(req.body?.csvText ?? '');
    const parsed = parseSubjectsCsv(csvText);
    const errors = [...parsed.errors];
    const actor = req.appUser!;

    try {
      const [instRows, existingSubjects] = await Promise.all([
        db.select().from(institutions).where(eq(institutions.active, true)).limit(1),
        db.select().from(subjects).where(eq(subjects.active, true)),
      ]);
      const inst = instRows[0];
      if (!inst) return sendError(res, 400, 'No hay una institución activa configurada.');

      const existingCodes = new Set(existingSubjects.map((s) => s.code.trim().toLowerCase()));
      for (const r of parsed.rows) {
        if (existingCodes.has(r.code.toLowerCase())) {
          errors.push({ row: r.rowNumber, field: 'codigo', message: `El código de materia "${r.code}" ya existe.` });
        }
      }

      if (errors.length > 0 || parsed.rows.length === 0) {
        return res.status(400).json({ imported: 0, errors, totalLines: parsed.totalLines, rejectedAll: true });
      }

      for (const r of parsed.rows) {
        await db.insert(subjects).values({
          institutionId: inst.id,
          code: r.code.toUpperCase(),
          name: r.name,
          area: r.area,
          description: r.description,
          updatedBy: actor.email,
        });
      }

      await logAudit({
        entityType: 'CSV_IMPORT_SUBJECTS',
        entityId: String(Date.now()),
        action: 'IMPORTACION_CSV',
        newValue: `${parsed.rows.length} materias cargadas desde CSV.`,
        performedBy: actor.id,
        performedByEmail: actor.email,
      });
      res.json({ imported: parsed.rows.length, errors: [], totalLines: parsed.totalLines });
    } catch (err) {
      sendError(res, 500, 'Error importando materias por CSV.', err);
    }
  }
);

diagnosticsRouter.get(
  '/csv/export/courses',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    try {
      const actor = req.appUser!;
      const [allCourses, allCampuses, allGrades] = await Promise.all([
        db.select().from(courses).where(eq(courses.active, true)),
        db.select().from(campuses),
        db.select().from(grades),
      ]);
      const scoped = isRector(actor) ? allCourses : allCourses.filter((c) => c.campusId === actor.campusId);
      const csv = toCsv(
        [...COURSE_CSV_HEADERS],
        scoped.map((c) => [
          allCampuses.find((cm) => cm.id === c.campusId)?.name ?? '',
          allGrades.find((g) => g.id === c.gradeId)?.code ?? '',
          c.code,
          c.name,
          c.shift,
          c.academicYear,
          c.capacity,
        ])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="cursos.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      sendError(res, 500, 'No se pudo exportar cursos.', err);
    }
  }
);

diagnosticsRouter.get(
  '/csv/export/subjects',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (_req, res) => {
    try {
      const allSubjects = await db.select().from(subjects).where(eq(subjects.active, true));
      const csv = toCsv(
        [...SUBJECT_CSV_HEADERS],
        allSubjects.map((s) => [s.code, s.name, s.area, s.description])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="materias.csv"');
      res.send('\uFEFF' + csv);
    } catch (err) {
      sendError(res, 500, 'No se pudo exportar materias.', err);
    }
  }
);

