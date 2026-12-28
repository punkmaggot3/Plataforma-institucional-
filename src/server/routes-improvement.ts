import { Router, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  campuses,
  coordinatorAssignments,
  courses,
  enrollments,
  grades,
  improvementDeadlines,
  improvementPlans,
  improvementRecords,
  periods,
  subjects,
  teacherAssignments,
  users,
} from '../db/schema.ts';
import { requireAuth, requireRoles, type AuthRequest } from '../middleware/auth.ts';
import { normalizeRole } from '../shared/grading.ts';
import {
  isSafeAttachmentDataUrl,
  isSafeImageDataUrl,
  isSafePdfDataUrl,
  safeParseJson,
  verifyPdfMagicBytes,
  type ImprovementBlock,
  type RecoveryMoment,
} from '../shared/media.ts';
import {
  computeAssignmentGradebook,
  createNotificationsBatch,
  findCourseNotificationRecipients,
  logAudit,
} from './gradebook.ts';

export const improvementRouter = Router();

function sendError(res: Response, status: number, message: string, err?: unknown) {
  if (err) console.error(`[IMPROVEMENT ${status}] ${message}:`, err);
  res.status(status).json({ error: message });
}

async function getCoordinatorScopes(userId: number, fallbackCampusId: number | null) {
  const rows = await db
    .select()
    .from(coordinatorAssignments)
    .where(and(eq(coordinatorAssignments.coordinatorUserId, userId), eq(coordinatorAssignments.active, true)));
  if (rows.length > 0) {
    return rows.map((r) => ({ campusId: r.campusId, shift: (r.shift || 'Todas').trim() }));
  }
  return fallbackCampusId ? [{ campusId: fallbackCampusId, shift: 'Todas' }] : [];
}

function matchesCoordScopes(
  scopes: Array<{ campusId: number; shift: string }>,
  campusId: number | null,
  shift: string | null | undefined
): boolean {
  if (campusId === null) return true;
  const targetShift = (shift || 'Todas').trim().toLowerCase();
  return scopes.some((s) => {
    if (s.campusId !== campusId) return false;
    const scShift = (s.shift || 'Todas').trim().toLowerCase();
    return (
      !scShift ||
      scShift === 'todas' ||
      scShift === 'todos' ||
      targetShift === 'todas' ||
      targetShift === 'todos' ||
      scShift === targetShift
    );
  });
}

async function canTeacherAccessAssignment(req: AuthRequest, assignmentId: number): Promise<boolean> {
  const user = req.appUser!;
  const role = normalizeRole(user.role);
  if (role === 'RECTOR') return true;
  if (role !== 'DOCENTE') return false;
  const [asg] = await db
    .select({ teacherUserId: teacherAssignments.teacherUserId })
    .from(teacherAssignments)
    .where(and(eq(teacherAssignments.id, assignmentId), eq(teacherAssignments.active, true)))
    .limit(1);
  return Boolean(asg && asg.teacherUserId === user.id);
}

const contentBlockSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.enum(['heading', 'paragraph', 'bullets', 'numbered', 'image']),
  content: z.string().max(10000).optional().default(''),
  items: z.array(z.string().max(2000)).max(100).optional().default([]),
  imageDataUrl: z.string().optional().default(''),
  caption: z.string().max(500).optional().default(''),
});

const momentSchema = z.object({
  label: z.string().trim().min(1).max(120),
  date: z.string().trim().min(1).max(40),
  note: z.string().trim().max(500).optional().default(''),
});

function validateBlocks(blocks: ImprovementBlock[]): string | null {
  for (const b of blocks) {
    if (b.type === 'image') {
      if (!b.imageDataUrl || !isSafeImageDataUrl(b.imageDataUrl)) {
        return 'Una de las imágenes del plan no es válida o supera el tamaño permitido (máx. 2 MB).';
      }
    }
  }
  return null;
}

// =========================================================================
// 1. PLAZOS DE PLANES DE MEJORAMIENTO (RECTOR Y COORDINADOR)
// =========================================================================

improvementRouter.get('/improvement/deadlines', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const periodIdFilter = req.query.periodId ? Number(req.query.periodId) : null;

    const [allDeadlines, allPeriods, allCampuses, allUsers] = await Promise.all([
      db
        .select()
        .from(improvementDeadlines)
        .where(eq(improvementDeadlines.active, true))
        .orderBy(desc(improvementDeadlines.dueDate), desc(improvementDeadlines.id)),
      db.select({ id: periods.id, name: periods.name, academicYear: periods.academicYear }).from(periods),
      db.select({ id: campuses.id, name: campuses.name }).from(campuses),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
    ]);

    const periodMap = new Map(allPeriods.map((p) => [p.id, `${p.name} ${p.academicYear}`]));
    const campusMap = new Map(allCampuses.map((c) => [c.id, c.name]));
    const userMap = new Map(allUsers.map((u) => [u.id, u.fullName]));

    let scoped = allDeadlines;
    if (periodIdFilter) {
      scoped = scoped.filter((d) => d.periodId === periodIdFilter);
    }

    if (role === 'COORDINADOR') {
      const scopes = await getCoordinatorScopes(user.id, user.campusId);
      scoped = scoped.filter((d) => matchesCoordScopes(scopes, d.campusId, d.shift));
    } else if (role === 'ESTUDIANTE') {
      const [enr] = await db
        .select({ courseId: enrollments.courseId })
        .from(enrollments)
        .where(and(eq(enrollments.studentUserId, user.id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        .limit(1);
      if (enr) {
        const [course] = await db.select().from(courses).where(eq(courses.id, enr.courseId)).limit(1);
        if (course) {
          scoped = scoped.filter((d) => {
            if (d.campusId !== null && d.campusId !== course.campusId) return false;
            const dShift = (d.shift || 'Todas').toLowerCase();
            return dShift === 'todas' || dShift === 'todos' || dShift === course.shift.toLowerCase();
          });
        }
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    res.json(
      scoped.map((d) => ({
        id: d.id,
        periodId: d.periodId,
        periodName: periodMap.get(d.periodId) ?? `Periodo ${d.periodId}`,
        campusId: d.campusId,
        campusName: d.campusId ? (campusMap.get(d.campusId) ?? `Sede ${d.campusId}`) : 'Todas las sedes',
        shift: d.shift,
        title: d.title,
        openDate: d.openDate,
        dueDate: d.dueDate,
        guidelines: d.guidelines,
        createdBy: d.createdBy,
        createdByName: d.createdBy ? (userMap.get(d.createdBy) ?? 'Directivo') : 'Sistema',
        active: d.active,
        isExpired: d.dueDate < today,
        createdAt: d.createdAt.toISOString(),
      }))
    );
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar los plazos de planes de mejoramiento.', err);
  }
});

const deadlinePayloadSchema = z.object({
  periodId: z.number().int().positive(),
  campusId: z.number().int().positive().nullable().optional(),
  shift: z.string().trim().min(1).max(30).optional().default('Todas'),
  title: z.string().trim().min(3).max(200),
  openDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de inicio inválida (YYYY-MM-DD).'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha límite inválida (YYYY-MM-DD).'),
  guidelines: z.string().trim().max(5000).optional().default(''),
});

improvementRouter.post(
  '/improvement/deadlines',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    const parsed = deadlinePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos de plazo inválidos.');
    }
    if (parsed.data.dueDate < parsed.data.openDate) {
      return sendError(res, 400, 'La fecha límite no puede ser anterior a la fecha de inicio.');
    }

    try {
      const user = req.appUser!;
      const role = normalizeRole(user.role);
      let campusId = parsed.data.campusId ?? null;
      let shift = parsed.data.shift || 'Todas';

      if (role === 'COORDINADOR') {
        const scopes = await getCoordinatorScopes(user.id, user.campusId);
        if (scopes.length === 0) {
          return sendError(res, 403, 'No tienes una sede asignada para definir plazos.');
        }
        if (campusId === null) {
          campusId = scopes[0].campusId;
        }
        if (!matchesCoordScopes(scopes, campusId, shift)) {
          return sendError(res, 403, 'Solo puedes definir plazos para tu sede y jornada asignada.');
        }
        const matchingScope = scopes.find((s) => s.campusId === campusId);
        if (matchingScope && matchingScope.shift.toLowerCase() !== 'todas' && shift.toLowerCase() === 'todas') {
          shift = matchingScope.shift;
        }
      }

      const [created] = await db
        .insert(improvementDeadlines)
        .values({
          periodId: parsed.data.periodId,
          campusId,
          shift,
          title: parsed.data.title,
          openDate: parsed.data.openDate,
          dueDate: parsed.data.dueDate,
          guidelines: parsed.data.guidelines,
          createdBy: user.id,
          updatedBy: user.email,
        })
        .returning();

      await logAudit({
        entityType: 'IMPROVEMENT_DEADLINE',
        entityId: created.id,
        action: 'CREAR_PLAZO_MEJORAMIENTO',
        newValue: `${created.title} (${created.openDate} → ${created.dueDate})`,
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.status(201).json(created);
    } catch (err) {
      sendError(res, 500, 'No se pudo registrar el plazo.', err);
    }
  }
);

improvementRouter.patch(
  '/improvement/deadlines/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    const parsed = deadlinePayloadSchema.partial().safeParse(req.body);
    if (!id || !parsed.success) return sendError(res, 400, 'Datos de actualización inválidos.');

    try {
      const user = req.appUser!;
      const role = normalizeRole(user.role);
      const [existing] = await db
        .select()
        .from(improvementDeadlines)
        .where(eq(improvementDeadlines.id, id))
        .limit(1);
      if (!existing || !existing.active) return sendError(res, 404, 'Plazo no encontrado.');

      if (role === 'COORDINADOR') {
        const scopes = await getCoordinatorScopes(user.id, user.campusId);
        if (!matchesCoordScopes(scopes, existing.campusId, existing.shift)) {
          return sendError(res, 403, 'No tienes permisos para modificar este plazo.');
        }
      }

      const nextOpen = parsed.data.openDate ?? existing.openDate;
      const nextDue = parsed.data.dueDate ?? existing.dueDate;
      if (nextDue < nextOpen) {
        return sendError(res, 400, 'La fecha límite no puede ser anterior a la fecha de inicio.');
      }

      const [updated] = await db
        .update(improvementDeadlines)
        .set({
          title: parsed.data.title ?? existing.title,
          openDate: nextOpen,
          dueDate: nextDue,
          guidelines: parsed.data.guidelines ?? existing.guidelines,
          shift: parsed.data.shift ?? existing.shift,
          campusId:
            role === 'RECTOR' && parsed.data.campusId !== undefined
              ? parsed.data.campusId
              : existing.campusId,
          updatedAt: new Date(),
          updatedBy: user.email,
        })
        .where(eq(improvementDeadlines.id, id))
        .returning();

      await logAudit({
        entityType: 'IMPROVEMENT_DEADLINE',
        entityId: id,
        action: 'ACTUALIZAR_PLAZO_MEJORAMIENTO',
        previousValue: `${existing.openDate} → ${existing.dueDate}`,
        newValue: `${updated.openDate} → ${updated.dueDate}`,
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.json(updated);
    } catch (err) {
      sendError(res, 500, 'No se pudo actualizar el plazo.', err);
    }
  }
);

improvementRouter.delete(
  '/improvement/deadlines/:id',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!id) return sendError(res, 400, 'ID inválido.');
    try {
      const user = req.appUser!;
      const role = normalizeRole(user.role);
      const [existing] = await db
        .select()
        .from(improvementDeadlines)
        .where(eq(improvementDeadlines.id, id))
        .limit(1);
      if (!existing || !existing.active) return sendError(res, 404, 'Plazo no encontrado.');

      if (role === 'COORDINADOR') {
        const scopes = await getCoordinatorScopes(user.id, user.campusId);
        if (!matchesCoordScopes(scopes, existing.campusId, existing.shift)) {
          return sendError(res, 403, 'No tienes permisos para eliminar este plazo.');
        }
      }

      await db
        .update(improvementDeadlines)
        .set({ active: false, updatedAt: new Date(), updatedBy: user.email })
        .where(eq(improvementDeadlines.id, id));

      await logAudit({
        entityType: 'IMPROVEMENT_DEADLINE',
        entityId: id,
        action: 'ELIMINAR_PLAZO_MEJORAMIENTO',
        previousValue: existing.title,
        newValue: 'Inactivo',
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 500, 'No se pudo eliminar el plazo.', err);
    }
  }
);

// =========================================================================
// 2. PLANES DE MEJORAMIENTO (DOCENTE, RECTOR, COORDINADOR, ESTUDIANTE < 3.0)
// =========================================================================

improvementRouter.get('/improvement/plans', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const periodIdFilter = req.query.periodId ? Number(req.query.periodId) : null;
    const courseIdFilter = req.query.courseId ? Number(req.query.courseId) : null;
    const assignmentIdFilter = req.query.assignmentId ? Number(req.query.assignmentId) : null;

    const [allPlans, allAsgs, allCourses, allGrades, allCampuses, allSubjects, allPeriods, allUsers, allDeadlines] =
      await Promise.all([
        db
          .select()
          .from(improvementPlans)
          .where(eq(improvementPlans.active, true))
          .orderBy(desc(improvementPlans.updatedAt), desc(improvementPlans.id)),
        db.select().from(teacherAssignments),
        db.select().from(courses),
        db.select().from(grades),
        db.select().from(campuses),
        db.select().from(subjects),
        db.select().from(periods),
        db.select({ id: users.id, fullName: users.fullName, documentNumber: users.documentNumber }).from(users),
        db.select().from(improvementDeadlines),
      ]);

    const asgMap = new Map(allAsgs.map((a) => [a.id, a]));
    const courseMap = new Map(allCourses.map((c) => [c.id, c]));
    const gradeMap = new Map(allGrades.map((g) => [g.id, g]));
    const campusMap = new Map(allCampuses.map((c) => [c.id, c]));
    const subjectMap = new Map(allSubjects.map((s) => [s.id, s]));
    const periodMap = new Map(allPeriods.map((p) => [p.id, `${p.name} ${p.academicYear}`]));
    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const deadlineMap = new Map(allDeadlines.map((d) => [d.id, d]));

    let coordScopes: Array<{ campusId: number; shift: string }> = [];
    if (role === 'COORDINADOR') {
      coordScopes = await getCoordinatorScopes(user.id, user.campusId);
    }

    let studentCourseId: number | null = null;
    if (role === 'ESTUDIANTE') {
      const [enr] = await db
        .select({ courseId: enrollments.courseId })
        .from(enrollments)
        .where(and(eq(enrollments.studentUserId, user.id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        .limit(1);
      studentCourseId = enr?.courseId ?? null;
    }

    const planIds = allPlans.map((p) => p.id);
    const allRecords =
      planIds.length > 0
        ? await db.select().from(improvementRecords).where(inArray(improvementRecords.planId, planIds))
        : [];

    const enrichedPlans = [];

    for (const plan of allPlans) {
      if (periodIdFilter && plan.periodId !== periodIdFilter) continue;
      if (assignmentIdFilter && plan.assignmentId !== assignmentIdFilter) continue;

      const asg = asgMap.get(plan.assignmentId);
      if (!asg) continue;
      const course = courseMap.get(asg.courseId);
      if (!course) continue;
      if (courseIdFilter && course.id !== courseIdFilter) continue;

      if (role === 'DOCENTE' && asg.teacherUserId !== user.id) continue;
      if (role === 'COORDINADOR' && !matchesCoordScopes(coordScopes, course.campusId, course.shift)) continue;
      if (role === 'ESTUDIANTE' && studentCourseId !== course.id) continue;

      const gb = await computeAssignmentGradebook(plan.assignmentId, plan.periodId);
      const passThreshold = gb?.model.passThreshold ?? 3.0;
      const eligibleRows = gb
        ? gb.rows.filter((r) => r.finalGrade !== null && r.finalGrade < passThreshold)
        : [];
      const planRecords = allRecords.filter((r) => r.planId === plan.id);

      // Strict rule: students ONLY see plans where their period grade is < 3.0 (or they have an existing record)
      if (role === 'ESTUDIANTE') {
        const myRow = gb?.rows.find((r) => r.studentId === user.id);
        const myRec = planRecords.find((r) => r.studentUserId === user.id) ?? null;
        const isEligible = (myRow?.finalGrade !== null && myRow?.finalGrade !== undefined && myRow.finalGrade < passThreshold) || Boolean(myRec);
        if (!isEligible) continue;

        const grade = gradeMap.get(course.gradeId);
        const campus = campusMap.get(course.campusId);
        const subject = subjectMap.get(asg.subjectId);
        const teacher = userMap.get(asg.teacherUserId);
        const dl = plan.deadlineId ? deadlineMap.get(plan.deadlineId) : null;

        enrichedPlans.push({
          id: plan.id,
          assignmentId: plan.assignmentId,
          periodId: plan.periodId,
          periodName: periodMap.get(plan.periodId) ?? '',
          deadlineId: plan.deadlineId,
          deadlineTitle: dl?.title ?? null,
          deadlineOpenDate: dl?.openDate ?? null,
          deadlineDueDate: dl?.dueDate ?? null,
          courseId: course.id,
          courseCode: course.code,
          gradeCode: grade?.code ?? '',
          campusId: course.campusId,
          campusName: campus?.name ?? '',
          shift: course.shift,
          subjectId: asg.subjectId,
          subjectName: subject?.name ?? '',
          subjectArea: subject?.area ?? '',
          teacherUserId: asg.teacherUserId,
          teacherName: teacher?.fullName ?? '',
          title: plan.title,
          mode: plan.mode as 'PDF' | 'EDITOR',
          pdfDataUrl: plan.pdfDataUrl,
          pdfFilename: plan.pdfFilename,
          contentBlocks: safeParseJson<ImprovementBlock[]>(plan.contentBlocksJson, []),
          teacherGuidelines: plan.teacherGuidelines,
          evaluationCriteria: plan.evaluationCriteria,
          eligibleCount: 1,
          gradedCount: myRec?.finalScore !== null && myRec?.finalScore !== undefined ? 1 : 0,
          confirmedCount: myRec?.studentConfirmation === 'CONFIRMADA' ? 1 : 0,
          objectedCount: myRec?.studentConfirmation === 'OBJETADA' ? 1 : 0,
          records: [],
          myPeriodGrade: myRow?.finalGrade ?? myRec?.originalPeriodGrade ?? null,
          myRecord: myRec
            ? {
                id: myRec.id,
                planId: myRec.planId,
                studentUserId: myRec.studentUserId,
                studentName: user.fullName,
                documentNumber: user.documentNumber,
                originalPeriodGrade: myRec.originalPeriodGrade,
                finalScore: myRec.finalScore,
                observations: myRec.observations,
                moments: safeParseJson<RecoveryMoment[]>(myRec.momentsJson, []),
                evaluationDescription: myRec.evaluationDescription,
                evaluationFileName: myRec.evaluationFileName,
                evaluationFileDataUrl: myRec.evaluationFileDataUrl,
                gradedAt: myRec.gradedAt?.toISOString() ?? null,
                studentConfirmation: myRec.studentConfirmation as 'PENDIENTE' | 'CONFIRMADA' | 'OBJETADA',
                studentComment: myRec.studentComment,
                confirmedAt: myRec.confirmedAt?.toISOString() ?? null,
                updatedAt: myRec.updatedAt.toISOString(),
              }
            : null,
          createdAt: plan.createdAt.toISOString(),
          updatedAt: plan.updatedAt.toISOString(),
        });
        continue;
      }

      const grade = gradeMap.get(course.gradeId);
      const campus = campusMap.get(course.campusId);
      const subject = subjectMap.get(asg.subjectId);
      const teacher = userMap.get(asg.teacherUserId);
      const dl = plan.deadlineId ? deadlineMap.get(plan.deadlineId) : null;

      enrichedPlans.push({
        id: plan.id,
        assignmentId: plan.assignmentId,
        periodId: plan.periodId,
        periodName: periodMap.get(plan.periodId) ?? '',
        deadlineId: plan.deadlineId,
        deadlineTitle: dl?.title ?? null,
        deadlineOpenDate: dl?.openDate ?? null,
        deadlineDueDate: dl?.dueDate ?? null,
        courseId: course.id,
        courseCode: course.code,
        gradeCode: grade?.code ?? '',
        campusId: course.campusId,
        campusName: campus?.name ?? '',
        shift: course.shift,
        subjectId: asg.subjectId,
        subjectName: subject?.name ?? '',
        subjectArea: subject?.area ?? '',
        teacherUserId: asg.teacherUserId,
        teacherName: teacher?.fullName ?? '',
        title: plan.title,
        mode: plan.mode as 'PDF' | 'EDITOR',
        pdfDataUrl: plan.pdfDataUrl,
        pdfFilename: plan.pdfFilename,
        contentBlocks: safeParseJson<ImprovementBlock[]>(plan.contentBlocksJson, []),
        teacherGuidelines: plan.teacherGuidelines,
        evaluationCriteria: plan.evaluationCriteria,
        eligibleCount: eligibleRows.length,
        gradedCount: planRecords.filter((r) => r.finalScore !== null).length,
        confirmedCount: planRecords.filter((r) => r.studentConfirmation === 'CONFIRMADA').length,
        objectedCount: planRecords.filter((r) => r.studentConfirmation === 'OBJETADA').length,
        records: planRecords.map((r) => {
          const st = userMap.get(r.studentUserId);
          return {
            id: r.id,
            planId: r.planId,
            studentUserId: r.studentUserId,
            studentName: st?.fullName ?? `Estudiante ${r.studentUserId}`,
            documentNumber: st?.documentNumber ?? '',
            originalPeriodGrade: r.originalPeriodGrade,
            finalScore: r.finalScore,
            observations: r.observations,
            moments: safeParseJson<RecoveryMoment[]>(r.momentsJson, []),
            evaluationDescription: r.evaluationDescription,
            evaluationFileName: r.evaluationFileName,
            evaluationFileDataUrl: r.evaluationFileDataUrl,
            gradedAt: r.gradedAt?.toISOString() ?? null,
            studentConfirmation: r.studentConfirmation as 'PENDIENTE' | 'CONFIRMADA' | 'OBJETADA',
            studentComment: r.studentComment,
            confirmedAt: r.confirmedAt?.toISOString() ?? null,
            updatedAt: r.updatedAt.toISOString(),
          };
        }),
        createdAt: plan.createdAt.toISOString(),
        updatedAt: plan.updatedAt.toISOString(),
      });
    }

    res.json(enrichedPlans);
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar los planes de mejoramiento.', err);
  }
});

// Returns ONLY students whose final grade for the period is strictly < passThreshold (3.0)
improvementRouter.get(
  '/improvement/eligible-students/:assignmentId/:periodId',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const assignmentId = Number(req.params.assignmentId);
    const periodId = Number(req.params.periodId);
    if (!assignmentId || !periodId) return sendError(res, 400, 'Parámetros inválidos.');

    try {
      const user = req.appUser!;
      const role = normalizeRole(user.role);

      const [asg] = await db
        .select({
          id: teacherAssignments.id,
          teacherUserId: teacherAssignments.teacherUserId,
          courseId: teacherAssignments.courseId,
          campusId: courses.campusId,
          shift: courses.shift,
        })
        .from(teacherAssignments)
        .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
        .where(eq(teacherAssignments.id, assignmentId))
        .limit(1);
      if (!asg) return sendError(res, 404, 'Asignación no encontrada.');

      if (role === 'DOCENTE' && asg.teacherUserId !== user.id) {
        return sendError(res, 403, 'Solo puedes consultar estudiantes de tus materias asignadas.');
      }
      if (role === 'COORDINADOR') {
        const scopes = await getCoordinatorScopes(user.id, user.campusId);
        if (!matchesCoordScopes(scopes, asg.campusId, asg.shift)) {
          return sendError(res, 403, 'Esta asignación pertenece a otra sede o jornada.');
        }
      }

      const gb = await computeAssignmentGradebook(assignmentId, periodId);
      if (!gb) return sendError(res, 404, 'Planilla no encontrada.');

      const passThreshold = gb.model.passThreshold ?? 3.0;
      const eligible = gb.rows.filter((r) => r.finalGrade !== null && r.finalGrade < passThreshold);

      const planIdParam = req.query.planId ? Number(req.query.planId) : null;
      const records = planIdParam
        ? await db.select().from(improvementRecords).where(eq(improvementRecords.planId, planIdParam))
        : [];
      const recMap = new Map(records.map((r) => [r.studentUserId, r]));

      res.json({
        passThreshold,
        totalStudents: gb.rows.length,
        eligibleCount: eligible.length,
        students: eligible.map((stu) => {
          const rec = recMap.get(stu.studentId);
          return {
            studentId: stu.studentId,
            fullName: stu.fullName,
            documentNumber: stu.documentNumber,
            email: stu.email,
            finalGrade: stu.finalGrade!,
            performanceLevel: stu.performanceLevel,
            record: rec
              ? {
                  id: rec.id,
                  planId: rec.planId,
                  studentUserId: rec.studentUserId,
                  studentName: stu.fullName,
                  documentNumber: stu.documentNumber,
                  originalPeriodGrade: rec.originalPeriodGrade,
                  finalScore: rec.finalScore,
                  observations: rec.observations,
                  moments: safeParseJson<RecoveryMoment[]>(rec.momentsJson, []),
                  evaluationDescription: rec.evaluationDescription,
                  evaluationFileName: rec.evaluationFileName,
                  evaluationFileDataUrl: rec.evaluationFileDataUrl,
                  gradedAt: rec.gradedAt?.toISOString() ?? null,
                  studentConfirmation: rec.studentConfirmation as 'PENDIENTE' | 'CONFIRMADA' | 'OBJETADA',
                  studentComment: rec.studentComment,
                  confirmedAt: rec.confirmedAt?.toISOString() ?? null,
                  updatedAt: rec.updatedAt.toISOString(),
                }
              : null,
          };
        }),
      });
    } catch (err) {
      sendError(res, 500, 'No se pudieron calcular los estudiantes que requieren plan de mejoramiento.', err);
    }
  }
);

const planPayloadSchema = z.object({
  assignmentId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  deadlineId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(3).max(200),
  mode: z.enum(['PDF', 'EDITOR']),
  pdfDataUrl: z.string().optional().default(''),
  pdfFilename: z.string().trim().max(240).optional().default(''),
  contentBlocks: z.array(contentBlockSchema).max(60).optional().default([]),
  teacherGuidelines: z.string().trim().min(5, 'Escribe las directrices para evaluar posteriormente a los estudiantes.').max(5000),
  evaluationCriteria: z.string().trim().max(3000).optional().default(''),
});

improvementRouter.post(
  '/improvement/plans',
  requireAuth,
  requireRoles('RECTOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const parsed = planPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos del plan inválidos.');
    }

    if (!(await canTeacherAccessAssignment(req, parsed.data.assignmentId))) {
      return sendError(res, 403, 'Solo puedes cargar planes de mejoramiento en tus cursos y materias asignadas.');
    }

    if (parsed.data.mode === 'PDF') {
      if (!parsed.data.pdfDataUrl || !isSafePdfDataUrl(parsed.data.pdfDataUrl) || !verifyPdfMagicBytes(parsed.data.pdfDataUrl)) {
        return sendError(res, 400, 'Adjunta un archivo PDF válido (máximo 7.5 MB).');
      }
    } else {
      if (parsed.data.contentBlocks.length === 0) {
        return sendError(res, 400, 'Agrega al menos un bloque de contenido (texto o imagen) en el editor.');
      }
      const blockErr = validateBlocks(parsed.data.contentBlocks);
      if (blockErr) return sendError(res, 400, blockErr);
    }

    try {
      const user = req.appUser!;
      const [created] = await db
        .insert(improvementPlans)
        .values({
          assignmentId: parsed.data.assignmentId,
          periodId: parsed.data.periodId,
          deadlineId: parsed.data.deadlineId ?? null,
          title: parsed.data.title,
          mode: parsed.data.mode,
          pdfDataUrl: parsed.data.mode === 'PDF' ? parsed.data.pdfDataUrl : '',
          pdfFilename: parsed.data.mode === 'PDF' ? (parsed.data.pdfFilename || 'plan_mejoramiento.pdf') : '',
          contentBlocksJson: parsed.data.mode === 'EDITOR' ? JSON.stringify(parsed.data.contentBlocks) : '[]',
          teacherGuidelines: parsed.data.teacherGuidelines,
          evaluationCriteria: parsed.data.evaluationCriteria,
          createdBy: user.id,
          updatedBy: user.email,
        })
        .returning();

      const [asg] = await db
        .select({ courseId: teacherAssignments.courseId, subjectName: subjects.name, courseCode: courses.code })
        .from(teacherAssignments)
        .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
        .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
        .where(eq(teacherAssignments.id, parsed.data.assignmentId))
        .limit(1);

      await logAudit({
        entityType: 'IMPROVEMENT_PLAN',
        entityId: created.id,
        courseId: asg?.courseId ?? null,
        action: 'CREAR_PLAN_MEJORAMIENTO',
        newValue: `${created.title} (${created.mode}) — ${asg?.courseCode ?? ''} ${asg?.subjectName ?? ''}`,
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.status(201).json(created);
    } catch (err) {
      sendError(res, 500, 'No se pudo guardar el plan de mejoramiento.', err);
    }
  }
);

improvementRouter.patch(
  '/improvement/plans/:id',
  requireAuth,
  requireRoles('RECTOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    const parsed = planPayloadSchema.partial().safeParse(req.body);
    if (!id || !parsed.success) return sendError(res, 400, 'Datos de actualización inválidos.');

    try {
      const [existing] = await db
        .select()
        .from(improvementPlans)
        .where(and(eq(improvementPlans.id, id), eq(improvementPlans.active, true)))
        .limit(1);
      if (!existing) return sendError(res, 404, 'Plan no encontrado.');

      if (!(await canTeacherAccessAssignment(req, existing.assignmentId))) {
        return sendError(res, 403, 'Sin permisos para modificar este plan.');
      }

      const nextMode = parsed.data.mode ?? (existing.mode as 'PDF' | 'EDITOR');
      if (nextMode === 'PDF' && parsed.data.pdfDataUrl !== undefined) {
        if (!parsed.data.pdfDataUrl || !isSafePdfDataUrl(parsed.data.pdfDataUrl) || !verifyPdfMagicBytes(parsed.data.pdfDataUrl)) {
          return sendError(res, 400, 'Archivo PDF inválido o supera el tamaño máximo (7.5 MB).');
        }
      }
      if (nextMode === 'EDITOR' && parsed.data.contentBlocks !== undefined) {
        const blockErr = validateBlocks(parsed.data.contentBlocks);
        if (blockErr) return sendError(res, 400, blockErr);
      }

      const [updated] = await db
        .update(improvementPlans)
        .set({
          title: parsed.data.title ?? existing.title,
          deadlineId: parsed.data.deadlineId !== undefined ? parsed.data.deadlineId : existing.deadlineId,
          mode: nextMode,
          pdfDataUrl:
            nextMode === 'PDF'
              ? (parsed.data.pdfDataUrl !== undefined ? parsed.data.pdfDataUrl : existing.pdfDataUrl)
              : '',
          pdfFilename:
            nextMode === 'PDF'
              ? (parsed.data.pdfFilename !== undefined ? parsed.data.pdfFilename : existing.pdfFilename)
              : '',
          contentBlocksJson:
            nextMode === 'EDITOR'
              ? (parsed.data.contentBlocks !== undefined ? JSON.stringify(parsed.data.contentBlocks) : existing.contentBlocksJson)
              : '[]',
          teacherGuidelines: parsed.data.teacherGuidelines ?? existing.teacherGuidelines,
          evaluationCriteria: parsed.data.evaluationCriteria ?? existing.evaluationCriteria,
          updatedAt: new Date(),
          updatedBy: req.appUser!.email,
        })
        .where(eq(improvementPlans.id, id))
        .returning();

      await logAudit({
        entityType: 'IMPROVEMENT_PLAN',
        entityId: id,
        action: 'ACTUALIZAR_PLAN_MEJORAMIENTO',
        newValue: updated.title,
        performedBy: req.appUser!.id,
        performedByEmail: req.appUser!.email,
      });

      res.json(updated);
    } catch (err) {
      sendError(res, 500, 'No se pudo actualizar el plan de mejoramiento.', err);
    }
  }
);

improvementRouter.delete(
  '/improvement/plans/:id',
  requireAuth,
  requireRoles('RECTOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!id) return sendError(res, 400, 'ID inválido.');
    try {
      const [existing] = await db
        .select()
        .from(improvementPlans)
        .where(and(eq(improvementPlans.id, id), eq(improvementPlans.active, true)))
        .limit(1);
      if (!existing) return sendError(res, 404, 'Plan no encontrado.');
      if (!(await canTeacherAccessAssignment(req, existing.assignmentId))) {
        return sendError(res, 403, 'Sin permisos para eliminar este plan.');
      }

      await db
        .update(improvementPlans)
        .set({ active: false, updatedAt: new Date(), updatedBy: req.appUser!.email })
        .where(eq(improvementPlans.id, id));

      await logAudit({
        entityType: 'IMPROVEMENT_PLAN',
        entityId: id,
        action: 'ELIMINAR_PLAN_MEJORAMIENTO',
        previousValue: existing.title,
        newValue: 'Inactivo',
        performedBy: req.appUser!.id,
        performedByEmail: req.appUser!.email,
      });

      res.json({ ok: true });
    } catch (err) {
      sendError(res, 500, 'No se pudo eliminar el plan.', err);
    }
  }
);

// =========================================================================
// 3. REGISTRO DE NOTA FINAL, OBSERVACIONES, MOMENTOS Y EVALUACIÓN (DOCENTE/RECTOR)
// =========================================================================

const recordSchema = z.object({
  finalScore: z.number().min(1.0).max(5.0).nullable().optional(),
  observations: z.string().trim().max(4000).optional().default(''),
  moments: z.array(momentSchema).max(20).optional().default([]),
  evaluationDescription: z.string().trim().max(3000).optional().default(''),
  evaluationFileName: z.string().trim().max(240).optional().default(''),
  evaluationFileDataUrl: z.string().optional().default(''),
});

improvementRouter.put(
  '/improvement/plans/:planId/records/:studentUserId',
  requireAuth,
  requireRoles('RECTOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const planId = Number(req.params.planId);
    const studentUserId = Number(req.params.studentUserId);
    const parsed = recordSchema.safeParse(req.body);
    if (!planId || !studentUserId || !parsed.success) {
      return sendError(res, 400, parsed.error?.issues[0]?.message || 'Datos de seguimiento inválidos.');
    }

    if (parsed.data.evaluationFileDataUrl && !isSafeAttachmentDataUrl(parsed.data.evaluationFileDataUrl)) {
      return sendError(res, 400, 'El archivo adjunto de evaluación debe ser PDF (máx. 7.5 MB) o imagen PNG/JPG/WebP (máx. 2 MB).');
    }

    try {
      const user = req.appUser!;
      const [plan] = await db
        .select()
        .from(improvementPlans)
        .where(and(eq(improvementPlans.id, planId), eq(improvementPlans.active, true)))
        .limit(1);
      if (!plan) return sendError(res, 404, 'Plan de mejoramiento no encontrado.');

      if (!(await canTeacherAccessAssignment(req, plan.assignmentId))) {
        return sendError(res, 403, 'Solo el docente asignado o Rectoría pueden calificar este plan.');
      }

      const gb = await computeAssignmentGradebook(plan.assignmentId, plan.periodId);
      if (!gb) return sendError(res, 404, 'No se pudo verificar la planilla del curso.');

      const passThreshold = gb.model.passThreshold ?? 3.0;
      const studentRow = gb.rows.find((r) => r.studentId === studentUserId);

      const [existing] = await db
        .select()
        .from(improvementRecords)
        .where(and(eq(improvementRecords.planId, planId), eq(improvementRecords.studentUserId, studentUserId)))
        .limit(1);

      // STRICT RULE: Only students with period final grade < 3.0 require an improvement plan
      if (!existing && (!studentRow || studentRow.finalGrade === null || studentRow.finalGrade >= passThreshold)) {
        return sendError(
          res,
          400,
          `Solo los estudiantes con rendimiento inferior a ${passThreshold.toFixed(1)} al final del periodo requieren plan de mejoramiento.`
        );
      }

      const origGrade = studentRow?.finalGrade ?? existing?.originalPeriodGrade ?? 0;
      const scoreChanged =
        parsed.data.finalScore !== undefined &&
        parsed.data.finalScore !== null &&
        parsed.data.finalScore !== existing?.finalScore;

      const roundedScore =
        parsed.data.finalScore !== undefined && parsed.data.finalScore !== null
          ? Math.round(parsed.data.finalScore * 10) / 10
          : (existing?.finalScore ?? null);

      const values = {
        originalPeriodGrade: origGrade,
        finalScore: roundedScore,
        observations: parsed.data.observations,
        momentsJson: JSON.stringify(parsed.data.moments),
        evaluationDescription: parsed.data.evaluationDescription,
        evaluationFileName: parsed.data.evaluationFileDataUrl
          ? (parsed.data.evaluationFileName || 'evaluacion_recuperacion')
          : '',
        evaluationFileDataUrl: parsed.data.evaluationFileDataUrl || '',
        gradedBy: roundedScore !== null ? user.id : (existing?.gradedBy ?? null),
        gradedAt: scoreChanged ? new Date() : (existing?.gradedAt ?? (roundedScore !== null ? new Date() : null)),
        // Reset confirmation to PENDIENTE whenever the teacher updates the final recovery grade
        studentConfirmation: scoreChanged ? 'PENDIENTE' : (existing?.studentConfirmation ?? 'PENDIENTE'),
        updatedAt: new Date(),
      };

      const [saved] = existing
        ? await db
            .update(improvementRecords)
            .set(values)
            .where(eq(improvementRecords.id, existing.id))
            .returning()
        : await db
            .insert(improvementRecords)
            .values({ planId, studentUserId, ...values })
            .returning();

      // Notify assigned Coordinator(s) whenever a final recovery grade is recorded/updated
      if (scoreChanged && roundedScore !== null) {
        const recipients = await findCourseNotificationRecipients(gb.assignment.courseId, gb.assignment.teacherUserId);
        const coordinators = recipients.filter((r) => r.role === 'COORDINADOR' && r.userId !== user.id);
        if (coordinators.length > 0) {
          const stuName = studentRow?.fullName ?? `Estudiante ${studentUserId}`;
          await createNotificationsBatch(
            coordinators.map((coord) => ({
              recipientUserId: coord.userId,
              recipientRole: 'COORDINADOR',
              type: 'RECOVERY_GRADE_RECORDED',
              title: `Nota final de recuperación registrada (${gb.assignment.courseCode} · ${gb.assignment.subjectName})`,
              message: `${user.fullName} registró la nota final de recuperación (${roundedScore.toFixed(1)}) para ${stuName} en "${plan.title}" (nota previa del periodo: ${origGrade.toFixed(1)}). Pendiente de confirmación del estudiante.`,
              justification: parsed.data.observations || 'Calificación final de plan de mejoramiento.',
              previousScore: origGrade.toFixed(1),
              newScore: roundedScore.toFixed(1),
              studentUserId,
              studentName: stuName,
              courseId: gb.assignment.courseId,
              courseCode: gb.assignment.courseCode,
              subjectId: gb.assignment.subjectId,
              subjectName: gb.assignment.subjectName,
              assignmentId: plan.assignmentId,
              periodId: plan.periodId,
              activityId: plan.id,
              activityName: plan.title,
              performedByUserId: user.id,
              performedByName: user.fullName,
              performedByEmail: user.email,
            }))
          );
        }
      }

      await logAudit({
        entityType: 'IMPROVEMENT_RECORD',
        entityId: saved.id,
        studentUserId,
        courseId: gb.assignment.courseId,
        action: existing ? 'ACTUALIZAR_RECUPERACION' : 'REGISTRAR_RECUPERACION',
        previousValue: existing?.finalScore !== null && existing?.finalScore !== undefined ? String(existing.finalScore) : 'Sin nota',
        newValue: roundedScore !== null ? String(roundedScore) : 'Seguimiento',
        reason: parsed.data.observations || plan.title,
        performedBy: user.id,
        performedByEmail: user.email,
      });

      res.json({
        ...saved,
        moments: safeParseJson<RecoveryMoment[]>(saved.momentsJson, []),
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo guardar el registro de recuperación.', err);
    }
  }
);

// =========================================================================
// 4. CONFIRMACIÓN O INCONFORMIDAD DEL ESTUDIANTE (NOTIFICA SIEMPRE AL COORDINADOR)
// =========================================================================

improvementRouter.post(
  '/improvement/records/:recordId/confirm',
  requireAuth,
  requireRoles('ESTUDIANTE'),
  async (req: AuthRequest, res) => {
    const recordId = Number(req.params.recordId);
    const schema = z.object({
      status: z.enum(['CONFIRMADA', 'OBJETADA']),
      comment: z.string().trim().max(2000).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!recordId || !parsed.success) {
      return sendError(res, 400, 'Respuesta de confirmación inválida.');
    }
    if (parsed.data.status === 'OBJETADA' && parsed.data.comment.length < 5) {
      return sendError(res, 400, 'Explica brevemente por qué no estás de acuerdo con la nota (mínimo 5 caracteres).');
    }

    try {
      const user = req.appUser!;
      const [record] = await db
        .select()
        .from(improvementRecords)
        .where(eq(improvementRecords.id, recordId))
        .limit(1);
      if (!record) return sendError(res, 404, 'Registro de recuperación no encontrado.');
      if (record.studentUserId !== user.id) {
        return sendError(res, 403, 'Solo puedes confirmar o responder sobre tu propia nota de recuperación.');
      }
      if (record.finalScore === null) {
        return sendError(res, 400, 'El docente aún no ha registrado una nota final de recuperación.');
      }

      const [updated] = await db
        .update(improvementRecords)
        .set({
          studentConfirmation: parsed.data.status,
          studentComment: parsed.data.comment,
          confirmedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(improvementRecords.id, recordId))
        .returning();

      const [plan] = await db.select().from(improvementPlans).where(eq(improvementPlans.id, record.planId)).limit(1);
      let notifiedCount = 0;

      if (plan) {
        const [asg] = await db
          .select({
            id: teacherAssignments.id,
            courseId: teacherAssignments.courseId,
            courseCode: courses.code,
            subjectId: teacherAssignments.subjectId,
            subjectName: subjects.name,
            teacherUserId: teacherAssignments.teacherUserId,
          })
          .from(teacherAssignments)
          .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
          .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
          .where(eq(teacherAssignments.id, plan.assignmentId))
          .limit(1);

        if (asg) {
          const recipients = await findCourseNotificationRecipients(asg.courseId, asg.teacherUserId);
          // ALWAYS notify coordinator(s) in BOTH cases (confirmada OR objetada), plus teacher on response!
          const targets = recipients.filter((r) => r.userId !== user.id);
          if (targets.length > 0) {
            const isConfirmed = parsed.data.status === 'CONFIRMADA';
            await createNotificationsBatch(
              targets.map((rec) => ({
                recipientUserId: rec.userId,
                recipientRole: rec.role,
                type: isConfirmed ? 'RECOVERY_GRADE_CONFIRMED' : 'RECOVERY_GRADE_OBJECTED',
                title: isConfirmed
                  ? `Estudiante confirmó nota de recuperación (${asg.courseCode} · ${asg.subjectName})`
                  : `Inconformidad en nota de recuperación (${asg.courseCode} · ${asg.subjectName})`,
                message: isConfirmed
                  ? `${user.fullName} CONFIRMÓ la nota final de recuperación (${record.finalScore!.toFixed(1)}) en "${plan.title}" (nota previa: ${record.originalPeriodGrade.toFixed(1)}).`
                  : `${user.fullName} NO CONFIRMÓ (objetó) la nota final de recuperación (${record.finalScore!.toFixed(1)}) en "${plan.title}" (nota previa: ${record.originalPeriodGrade.toFixed(1)}).`,
                justification:
                  parsed.data.comment ||
                  (isConfirmed
                    ? 'El estudiante manifestó conformidad con la calificación final de recuperación.'
                    : 'El estudiante solicitó revisión de su calificación.'),
                previousScore: record.originalPeriodGrade.toFixed(1),
                newScore: record.finalScore!.toFixed(1),
                studentUserId: user.id,
                studentName: user.fullName,
                courseId: asg.courseId,
                courseCode: asg.courseCode,
                subjectId: asg.subjectId,
                subjectName: asg.subjectName,
                assignmentId: plan.assignmentId,
                periodId: plan.periodId,
                activityId: plan.id,
                activityName: plan.title,
                performedByUserId: user.id,
                performedByName: user.fullName,
                performedByEmail: user.email,
              }))
            );
            notifiedCount = targets.length;
          }

          await logAudit({
            entityType: 'IMPROVEMENT_RECORD',
            entityId: recordId,
            studentUserId: user.id,
            courseId: asg.courseId,
            action: parsed.data.status === 'CONFIRMADA' ? 'CONFIRMAR_NOTA_RECUPERACION' : 'OBJETAR_NOTA_RECUPERACION',
            previousValue: `Nota ${record.finalScore!.toFixed(1)}`,
            newValue: parsed.data.status,
            reason: parsed.data.comment,
            performedBy: user.id,
            performedByEmail: user.email,
          });
        }
      }

      res.json({
        ...updated,
        moments: safeParseJson<RecoveryMoment[]>(updated.momentsJson, []),
        notifiedCount,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo registrar tu confirmación.', err);
    }
  }
);
