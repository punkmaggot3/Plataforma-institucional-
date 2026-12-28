import { Router, type Response } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  auditLogs,
  autoEvalResponses,
  autoEvalRubrics,
  autoEvalSubmissions,
  campuses,
  coevalIndicators,
  coevalRecords,
  coordinatorAssignments,
  courses,
  dbaCatalog,
  diagnosticAnswers,
  diagnosticAttempts,
  enrollments,
  environmentalCriteria,
  environmentalLogs,
  grades,
  gradingModels,
  heteroCauses,
  heteroEvents,
  institutions,
  notifications,
  periods,
  proceduralActivities,
  proceduralScores,
  questionBank,
  quizAnswers,
  quizParticipants,
  quizSessions,
  subjects,
  teacherAssignments,
  transfers,
  userSessions,
  users,
} from '../db/schema.ts';
import {
  canCoordinatorAccessCampusShift,
  canManageUserRecord,
  getCoordinatorEffectiveScopes,
  isRector,
  requireAuth,
  requireRoles,
  type AuthRequest,
} from '../middleware/auth.ts';
import {
  computeAdjustedAutoScore,
  computeHeteroScore,
  normalizeRole,
  trafficImpactFromStatus,
} from '../shared/grading.ts';
import { toCsv } from '../shared/csv.ts';
import {
  computeAssignmentGradebook,
  computeCourseConsolidatedReport,
  createNotificationsBatch,
  findCourseNotificationRecipients,
  getDiagnosticWeaknessAnalytics,
  getRecentAuditLogs,
  logAudit,
  rebalanceProceduralWeights,
  resolveGradingModelForCourse,
} from './gradebook.ts';
import { broadcastRoomUpdate, buildQuizSessionReport, buildRoomSnapshot, type QuizQuestionSnapshot } from './quizWs.ts';
import { computeQuizGrade, computeQuizPointsPerQuestion, mapToIcfesArea } from '../shared/icfes.ts';
import { isSafeImageDataUrl } from '../shared/media.ts';
import { runSeedIfNeeded } from './seed.ts';
import { authRouter } from './routes-auth.ts';
import { diagnosticsRouter } from './routes-diagnostics.ts';
import { maintenanceRouter } from './routes-maintenance.ts';
import { improvementRouter } from './routes-improvement.ts';
import { hashPassword } from './password.ts';

export const apiRouter = Router();

apiRouter.use(authRouter);
apiRouter.use(diagnosticsRouter);
apiRouter.use(maintenanceRouter);
apiRouter.use(improvementRouter);

function sendError(res: Response, status: number, message: string, err?: unknown) {
  if (err) {
    console.error(`[API ${status}] ${message}:`, err);
  }
  res.status(status).json({ error: message });
}

async function assertTeacherOwnsAssignment(req: AuthRequest, assignmentId: number): Promise<boolean> {
  if (!req.appUser) return false;
  const role = normalizeRole(req.appUser.role);
  if (role === 'RECTOR') return true;
  if (role === 'COORDINADOR') {
    const [row] = await db
      .select({ campusId: courses.campusId, shift: courses.shift })
      .from(teacherAssignments)
      .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
      .where(eq(teacherAssignments.id, assignmentId))
      .limit(1);
    return Boolean(row && canCoordinatorAccessCampusShift(req.appUser, row.campusId, row.shift));
  }
  if (role !== 'DOCENTE') return false;
  const [asg] = await db
    .select({
      teacherUserId: teacherAssignments.teacherUserId,
    })
    .from(teacherAssignments)
    .where(eq(teacherAssignments.id, assignmentId))
    .limit(1);
  if (!asg) return false;
  // Un docente SOLO puede ver y ajustar notas de las áreas donde tiene asignación académica.
  // Ser director de curso solo otorga vista de lectura del consolidado en Dirección de curso.
  return asg.teacherUserId === req.appUser.id;
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

// ---------- AUTH & BOOTSTRAP ----------

apiRouter.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    await runSeedIfNeeded();
    res.json({ user: req.appUser });
  } catch (err) {
    sendError(res, 500, 'No fue posible cargar el perfil de usuario.', err);
  }
});

apiRouter.get('/academic/bootstrap', requireAuth, async (req: AuthRequest, res) => {
  try {
    await runSeedIfNeeded();
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const [
      instRows,
      campusRows,
      modelRows,
      gradeRows,
      courseRows,
      periodRows,
      subjectRows,
      userRows,
      assignmentRows,
      coordAssignRows,
      enrollmentRows,
      causeRows,
      envCriteriaRows,
      dbaRows,
    ] = await Promise.all([
      db.select().from(institutions).orderBy(institutions.id),
      db.select().from(campuses).orderBy(campuses.id),
      db.select().from(gradingModels).orderBy(gradingModels.id),
      db.select().from(grades).orderBy(grades.levelOrder, grades.id),
      db.select().from(courses).orderBy(courses.code),
      db.select().from(periods).orderBy(periods.academicYear, periods.periodNumber),
      db.select().from(subjects).orderBy(subjects.name),
      db
        .select({
          id: users.id,
          uid: users.uid,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          fullName: users.fullName,
          documentNumber: users.documentNumber,
          role: users.role,
          specialty: users.specialty,
          campusId: users.campusId,
          shift: users.shift,
          assignedCourseId: users.assignedCourseId,
          assignedGradeId: users.assignedGradeId,
          active: users.active,
        })
        .from(users)
        .orderBy(users.role, users.fullName),
      db.select().from(teacherAssignments).orderBy(teacherAssignments.id),
      db.select().from(coordinatorAssignments).orderBy(coordinatorAssignments.id),
      db.select().from(enrollments).orderBy(enrollments.id),
      db.select().from(heteroCauses).orderBy(heteroCauses.name),
      db.select().from(environmentalCriteria).orderBy(environmentalCriteria.id),
      db.select().from(dbaCatalog).orderBy(dbaCatalog.dbaCode),
    ]);

    // Map active coordinator scopes by coordinatorUserId
    const scopesByCoordId = new Map<number, Array<{ id: number; campusId: number; shift: string }>>();
    for (const ca of coordAssignRows) {
      if (!ca.active) continue;
      const list = scopesByCoordId.get(ca.coordinatorUserId) ?? [];
      list.push({ id: ca.id, campusId: ca.campusId, shift: ca.shift });
      scopesByCoordId.set(ca.coordinatorUserId, list);
    }

    const enrichedUsers = userRows.map((u) => ({
      ...u,
      coordinatorScopes:
        normalizeRole(u.role) === 'COORDINADOR' ? (scopesByCoordId.get(u.id) ?? []) : undefined,
    }));

    // Strict server-side scoping by cargo
    const myEnrollmentCourseIds = new Set(
      enrollmentRows.filter((e) => e.studentUserId === user.id && e.status === 'ACTIVA' && e.active).map((e) => e.courseId)
    );
    const myTeachingCourseIds = new Set(
      assignmentRows.filter((a) => a.active && a.teacherUserId === user.id).map((a) => a.courseId)
    );
    const coordCampusIds = new Set(getCoordinatorEffectiveScopes(user).map((s) => s.campusId));

    const scopedCampuses =
      role === 'RECTOR'
        ? campusRows
        : role === 'COORDINADOR'
          ? campusRows.filter((c) => coordCampusIds.has(c.id))
          : campusRows.filter((c) => !user.campusId || c.id === user.campusId);

    const scopedCourses = courseRows.filter((c) => {
      if (role === 'RECTOR') return true;
      if (role === 'COORDINADOR') return canCoordinatorAccessCampusShift(user, c.campusId, c.shift);
      if (role === 'DOCENTE') {
        if (myTeachingCourseIds.has(c.id)) return true;
        if (user.assignedCourseId && c.id === user.assignedCourseId) return true;
        return false;
      }
      return myEnrollmentCourseIds.has(c.id);
    });

    const allowedCourseIds = new Set(scopedCourses.map((c) => c.id));
    const scopedEnrollments = enrollmentRows.filter((e) => {
      if (role === 'ESTUDIANTE') return e.studentUserId === user.id;
      return allowedCourseIds.has(e.courseId);
    });
    const allowedStudentIds = new Set(scopedEnrollments.map((e) => e.studentUserId));

    const scopedUsers = enrichedUsers.filter((u) => {
      const uRole = normalizeRole(u.role);
      if (role === 'RECTOR') return true;
      if (role === 'COORDINADOR') {
        if (u.id === user.id) return true;
        if (uRole === 'DOCENTE') return true; // Needed to assign teachers to courses in coordinator's campus/shift
        if (uRole === 'ESTUDIANTE') {
          return (
            allowedStudentIds.has(u.id) ||
            canCoordinatorAccessCampusShift(user, u.campusId, u.shift)
          );
        }
        return false;
      }
      if (role === 'DOCENTE') {
        if (u.id === user.id) return true;
        return uRole === 'ESTUDIANTE' && allowedStudentIds.has(u.id);
      }
      return u.id === user.id;
    });

    const scopedAssignments = assignmentRows.filter((a) => {
      if (role === 'RECTOR') return true;
      if (role === 'COORDINADOR') return allowedCourseIds.has(a.courseId);
      if (role === 'DOCENTE') return a.teacherUserId === user.id;
      return allowedCourseIds.has(a.courseId);
    });

    const scopedCoordAssignments =
      role === 'RECTOR'
        ? coordAssignRows
        : role === 'COORDINADOR'
          ? coordAssignRows.filter((ca) => ca.coordinatorUserId === user.id)
          : [];

    res.json({
      institutions: instRows,
      campuses: scopedCampuses,
      gradingModels: modelRows,
      grades: gradeRows,
      courses: scopedCourses,
      periods: periodRows,
      subjects: subjectRows,
      users: scopedUsers,
      teacherAssignments: scopedAssignments,
      coordinatorAssignments: scopedCoordAssignments,
      enrollments: scopedEnrollments,
      heteroCauses: causeRows,
      environmentalCriteria: envCriteriaRows,
      dbaCatalog: dbaRows,
    });
  } catch (err) {
    sendError(res, 500, 'Error cargando estructura académica.', err);
  }
});

// ---------- DASHBOARD & ANALYTICS ----------

apiRouter.get('/dashboard', requireAuth, async (req: AuthRequest, res) => {
  try {
    await runSeedIfNeeded();
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const periodIdParam = Number(req.query.periodId || 0);
    const campusIdParam = Number(req.query.campusId || 0) || undefined;
    const gradeIdParam = Number(req.query.gradeId || 0) || undefined;
    const courseIdParam = Number(req.query.courseId || 0) || undefined;
    const shiftParam = String(req.query.shift || '').trim() || undefined;

    const coordAllowedCampusIds = new Set(getCoordinatorEffectiveScopes(user).map((s) => s.campusId));
    // Enforce strict scope on query params
    if (role === 'COORDINADOR' && campusIdParam && !coordAllowedCampusIds.has(campusIdParam)) {
      return sendError(res, 403, 'Solo puedes consultar indicadores de tus sedes asignadas.');
    }

    const allPeriods = await db.select().from(periods).orderBy(periods.periodNumber);
    const activePeriod = allPeriods.find((p) => p.id === periodIdParam) ?? allPeriods[0];

    const [allAssignments, allCourses, questionCountRes, envLogs, diagAnalytics, rawRecentLogs] =
      await Promise.all([
        db.select().from(teacherAssignments).where(eq(teacherAssignments.active, true)),
        db.select().from(courses).where(eq(courses.active, true)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(questionBank)
          .where(eq(questionBank.active, true)),
        activePeriod
          ? db.select().from(environmentalLogs).where(eq(environmentalLogs.periodId, activePeriod.id))
          : Promise.resolve([]),
        getDiagnosticWeaknessAnalytics({
          campusId: campusIdParam,
          gradeId: gradeIdParam,
          courseId: courseIdParam,
          shift: shiftParam,
          allowedCampusId: role === 'COORDINADOR' && coordAllowedCampusIds.size === 1 ? Array.from(coordAllowedCampusIds)[0] : undefined,
          allowedStudentUserId: role === 'ESTUDIANTE' ? user.id : undefined,
        }),
        role === 'ESTUDIANTE' ? getRecentAuditLogs(12, user.id) : getRecentAuditLogs(40),
      ]);

    const myTeacherCourseIds = new Set(
      role === 'DOCENTE'
        ? allAssignments.filter((a) => a.teacherUserId === user.id).map((a) => a.courseId)
        : []
    );
    if (role === 'DOCENTE' && user.assignedCourseId) {
      myTeacherCourseIds.add(user.assignedCourseId);
    }

    const filteredCourses = allCourses.filter((c) => {
      if (role === 'COORDINADOR' && !canCoordinatorAccessCampusShift(user, c.campusId, c.shift)) return false;
      if (role === 'DOCENTE' && !myTeacherCourseIds.has(c.id)) return false;
      if (campusIdParam && c.campusId !== campusIdParam) return false;
      if (gradeIdParam && c.gradeId !== gradeIdParam) return false;
      if (courseIdParam && c.id !== courseIdParam) return false;
      if (shiftParam && c.shift.toLowerCase() !== shiftParam.toLowerCase()) return false;
      return true;
    });
    const allowedCourseIds = new Set(filteredCourses.map((c) => c.id));
    const scopedAssignments = allAssignments.filter((a) => {
      if (!allowedCourseIds.has(a.courseId)) return false;
      if (role === 'DOCENTE') return a.teacherUserId === user.id;
      return true;
    });

    const blockedGlobalEntities = new Set(['DATABASE', 'COORDINATOR_ASSIGNMENT']);
    const recentLogs =
      role === 'RECTOR' || role === 'ESTUDIANTE'
        ? rawRecentLogs.slice(0, 12)
        : rawRecentLogs
            .filter((l) => {
              if (blockedGlobalEntities.has(l.entityType)) return false;
              if (l.performedBy === user.id) return true;
              if (l.courseId && allowedCourseIds.has(l.courseId)) return true;
              return false;
            })
            .slice(0, 12);

    const scopedEnrCount =
      allowedCourseIds.size > 0
        ? await db
            .select({ count: sql<number>`count(distinct ${enrollments.studentUserId})::int` })
            .from(enrollments)
            .where(and(inArray(enrollments.courseId, Array.from(allowedCourseIds)), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        : [{ count: 0 }];

    const courseSummaries = [];
    if (activePeriod && role !== 'ESTUDIANTE') {
      for (const asg of scopedAssignments) {
        const gb = await computeAssignmentGradebook(asg.id, activePeriod.id);
        if (gb) {
          courseSummaries.push({
            assignmentId: asg.id,
            courseCode: gb.assignment.courseCode,
            subjectName: gb.assignment.subjectName,
            teacherName: gb.assignment.teacherName,
            studentCount: gb.summary.studentCount,
            courseAverage: gb.summary.courseAverage,
            passingCount: gb.summary.passingCount,
            atRiskCount: gb.summary.atRiskCount,
          });
        }
      }
    }

    const validAverages = courseSummaries
      .map((c) => c.courseAverage)
      .filter((n): n is number => n !== null);
    const institutionalAverage =
      validAverages.length > 0
        ? Math.round((validAverages.reduce((a, b) => a + b, 0) / validAverages.length) * 100) / 100
        : null;

    const scopedEnvLogs = envLogs.filter((l) => allowedCourseIds.has(l.courseId));
    const trafficSummary = {
      VERDE: scopedEnvLogs.filter((l) => l.status === 'VERDE').length,
      AMARILLO: scopedEnvLogs.filter((l) => l.status === 'AMARILLO').length,
      ROJO: scopedEnvLogs.filter((l) => l.status === 'ROJO').length,
    };

    res.json({
      period: activePeriod,
      kpis: {
        activeStudents: role === 'ESTUDIANTE' ? 1 : (scopedEnrCount[0]?.count ?? 0),
        activeAssignments: scopedAssignments.length,
        questionBankCount: questionCountRes[0]?.count ?? 0,
        institutionalAverage,
        diagnosticAverage: diagAnalytics.averageScore,
        diagnosticAttempts: diagAnalytics.totalAttempts,
      },
      courseSummaries,
      trafficSummary,
      diagnosticWeaknesses: diagAnalytics,
      recentAuditLogs: recentLogs,
    });
  } catch (err) {
    sendError(res, 500, 'Error calculando indicadores del panel.', err);
  }
});

// ---------- ACADEMIC CRUD (ADMIN) ----------

const institutionSchema = z.object({
  name: z.string().min(3),
  daneCode: z.string().min(4),
  nit: z.string().optional().default(''),
  city: z.string().min(2),
  department: z.string().min(2),
  rectorName: z.string().optional().default(''),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/institutions', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = institutionSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de institución inválidos.');
  try {
    const [created] = await db
      .insert(institutions)
      .values({ ...parsed.data, updatedBy: req.appUser!.email })
      .returning();
    await logAudit({
      entityType: 'INSTITUTION',
      entityId: created.id,
      action: 'CREAR',
      newValue: created.name,
      reason: 'Registro de institución',
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la institución.', err);
  }
});

apiRouter.patch('/academic/institutions/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = institutionSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const [updated] = await db
      .update(institutions)
      .set({ ...parsed.data, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(eq(institutions.id, id))
      .returning();
    if (!updated) return sendError(res, 404, 'Institución no encontrada.');
    await logAudit({
      entityType: 'INSTITUTION',
      entityId: id,
      action: parsed.data.active === false ? 'DESACTIVAR' : 'ACTUALIZAR',
      newValue: JSON.stringify(parsed.data),
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar la institución.', err);
  }
});

const campusSchema = z.object({
  institutionId: z.number().int().positive(),
  name: z.string().min(2),
  address: z.string().optional().default(''),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/campuses', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = campusSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de sede inválidos.');
  try {
    const [created] = await db.insert(campuses).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    await logAudit({ entityType: 'CAMPUS', entityId: created.id, action: 'CREAR', newValue: created.name, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la sede.', err);
  }
});

apiRouter.patch('/academic/campuses/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = campusSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const [updated] = await db.update(campuses).set({ ...parsed.data, updatedAt: new Date(), updatedBy: req.appUser!.email }).where(eq(campuses.id, id)).returning();
    if (!updated) return sendError(res, 404, 'Sede no encontrada.');
    await logAudit({ entityType: 'CAMPUS', entityId: id, action: parsed.data.active === false ? 'DESACTIVAR' : parsed.data.active === true ? 'REACTIVAR' : 'ACTUALIZAR', newValue: JSON.stringify(parsed.data), performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar la sede.', err);
  }
});

apiRouter.delete('/academic/campuses/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!id) return sendError(res, 400, 'ID de sede inválido.');
  try {
    const [target] = await db.select().from(campuses).where(eq(campuses.id, id)).limit(1);
    if (!target) return sendError(res, 404, 'Sede no encontrada.');
    const activeCourses = await db
      .select({ id: courses.id, code: courses.code })
      .from(courses)
      .where(and(eq(courses.campusId, id), eq(courses.active, true)));
    if (activeCourses.length > 0) {
      return sendError(
        res,
        409,
        `No puedes eliminar "${target.name}" porque tiene ${activeCourses.length} curso(s) activo(s) asignado(s). Reasígnalos o desactívalos primero.`
      );
    }
    const [updated] = await db
      .update(campuses)
      .set({ active: false, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(eq(campuses.id, id))
      .returning();
    await logAudit({
      entityType: 'CAMPUS',
      entityId: id,
      action: 'ELIMINAR',
      previousValue: target.name,
      newValue: 'Inactiva',
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json({ ok: true, campus: updated });
  } catch (err) {
    sendError(res, 500, 'No se pudo eliminar la sede.', err);
  }
});

apiRouter.post('/academic/campuses/:id/assign-courses', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const campusId = Number(req.params.id);
  const schema = z.object({
    courseIds: z.array(z.number().int().positive()).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!campusId || !parsed.success) {
    return sendError(res, 400, 'Selecciona al menos un curso válido para asignar a la sede.');
  }
  try {
    const [campus] = await db.select().from(campuses).where(eq(campuses.id, campusId)).limit(1);
    if (!campus || !campus.active) return sendError(res, 404, 'La sede seleccionada no existe o está inactiva.');

    const updated = await db
      .update(courses)
      .set({ campusId, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(inArray(courses.id, parsed.data.courseIds))
      .returning({ id: courses.id, code: courses.code });

    await logAudit({
      entityType: 'CAMPUS',
      entityId: campusId,
      action: 'ASIGNAR_CURSOS',
      newValue: `Cursos asignados a ${campus.name}: ${updated.map((c) => c.code).join(', ')}`,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });

    res.json({ ok: true, campus, assignedCount: updated.length, courses: updated });
  } catch (err) {
    sendError(res, 500, 'No se pudieron asignar los cursos a la sede.', err);
  }
});

const gradeSchema = z.object({
  institutionId: z.number().int().positive(),
  code: z.string().min(1),
  name: z.string().min(2),
  levelOrder: z.number().int().min(0),
  gradingModelId: z.number().int().nullable().optional(),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/grades', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = gradeSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de grado inválidos.');
  try {
    const [created] = await db.insert(grades).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    await logAudit({ entityType: 'GRADE', entityId: created.id, action: 'CREAR', newValue: created.name, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el grado.', err);
  }
});

apiRouter.patch('/academic/grades/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = gradeSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const [updated] = await db.update(grades).set({ ...parsed.data, updatedAt: new Date(), updatedBy: req.appUser!.email }).where(eq(grades.id, id)).returning();
    if (!updated) return sendError(res, 404, 'Grado no encontrado.');
    await logAudit({ entityType: 'GRADE', entityId: id, action: parsed.data.active === false ? 'DESACTIVAR' : 'ACTUALIZAR', newValue: JSON.stringify(parsed.data), performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el grado.', err);
  }
});

const courseSchema = z.object({
  campusId: z.number().int().positive(),
  gradeId: z.number().int().positive(),
  code: z.string().min(2),
  name: z.string().min(2),
  shift: z.string().optional().default('Mañana'),
  academicYear: z.number().int().default(2026),
  capacity: z.number().int().min(1).default(35),
  gradingModelId: z.number().int().nullable().optional(),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/courses', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = courseSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de curso inválidos.');
  try {
    const [created] = await db.insert(courses).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    await logAudit({ entityType: 'COURSE', entityId: created.id, courseId: created.id, action: 'CREAR', newValue: created.code, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el curso.', err);
  }
});

apiRouter.patch('/academic/courses/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = courseSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const patch = {
      ...parsed.data,
      ...(parsed.data.code !== undefined ? { code: parsed.data.code.trim().toUpperCase() } : {}),
      updatedAt: new Date(),
      updatedBy: req.appUser!.email,
    };
    const [updated] = await db.update(courses).set(patch).where(eq(courses.id, id)).returning();
    if (!updated) return sendError(res, 404, 'Curso no encontrado.');
    await logAudit({
      entityType: 'COURSE',
      entityId: id,
      courseId: id,
      action: parsed.data.active === false ? 'DESACTIVAR' : parsed.data.active === true ? 'REACTIVAR' : 'ACTUALIZAR',
      newValue: JSON.stringify(parsed.data),
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el curso.', err);
  }
});

apiRouter.delete('/academic/courses/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!id) return sendError(res, 400, 'ID de curso inválido.');
  try {
    const [target] = await db.select().from(courses).where(eq(courses.id, id)).limit(1);
    if (!target) return sendError(res, 404, 'Curso no encontrado.');
    await db
      .update(courses)
      .set({ active: false, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(eq(courses.id, id));
    await logAudit({
      entityType: 'COURSE',
      entityId: id,
      courseId: id,
      action: 'ELIMINAR',
      previousValue: `${target.code} — ${target.name} (${target.shift})`,
      newValue: 'Inactivo',
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudo eliminar el curso.', err);
  }
});

const periodSchema = z.object({
  institutionId: z.number().int().positive(),
  academicYear: z.number().int(),
  periodNumber: z.number().int().min(1).max(3),
  name: z.string().min(3),
  startDate: z.string().min(8),
  endDate: z.string().min(8),
  weightPercent: z.number().min(1).max(100),
  isClosed: z.boolean().optional(),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/periods', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = periodSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de periodo inválidos.');
  try {
    const [created] = await db.insert(periods).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    await logAudit({ entityType: 'PERIOD', entityId: created.id, action: 'CREAR', newValue: created.name, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el periodo.', err);
  }
});

apiRouter.patch('/academic/periods/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = periodSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const [updated] = await db.update(periods).set({ ...parsed.data, updatedAt: new Date(), updatedBy: req.appUser!.email }).where(eq(periods.id, id)).returning();
    if (!updated) return sendError(res, 404, 'Periodo no encontrado.');
    await logAudit({ entityType: 'PERIOD', entityId: id, action: parsed.data.active === false ? 'DESACTIVAR' : 'ACTUALIZAR', newValue: JSON.stringify(parsed.data), performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el periodo.', err);
  }
});

const subjectSchema = z.object({
  institutionId: z.number().int().positive(),
  code: z.string().min(2),
  name: z.string().min(2),
  area: z.string().min(2),
  description: z.string().optional().default(''),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/subjects', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const parsed = subjectSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de materia inválidos.');
  try {
    const [created] = await db.insert(subjects).values({ ...parsed.data, code: parsed.data.code.toUpperCase(), updatedBy: req.appUser!.email }).returning();
    await logAudit({ entityType: 'SUBJECT', entityId: created.id, action: 'CREAR', newValue: created.name, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la materia.', err);
  }
});

apiRouter.patch('/academic/subjects/:id', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = subjectSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  if (!isRector(req.appUser!) && parsed.data.active !== undefined) {
    return sendError(res, 403, 'Solo el Rector puede desactivar o reactivar materias.');
  }
  try {
    const patch = {
      ...parsed.data,
      ...(parsed.data.code !== undefined ? { code: parsed.data.code.trim().toUpperCase() } : {}),
      updatedAt: new Date(),
      updatedBy: req.appUser!.email,
    };
    const [updated] = await db.update(subjects).set(patch).where(eq(subjects.id, id)).returning();
    if (!updated) return sendError(res, 404, 'Materia no encontrada.');
    await logAudit({
      entityType: 'SUBJECT',
      entityId: id,
      action: parsed.data.active === false ? 'DESACTIVAR' : parsed.data.active === true ? 'REACTIVAR' : 'ACTUALIZAR',
      newValue: JSON.stringify(parsed.data),
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar la materia.', err);
  }
});

apiRouter.delete('/academic/subjects/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!id) return sendError(res, 400, 'ID de materia inválido.');
  try {
    const [target] = await db.select().from(subjects).where(eq(subjects.id, id)).limit(1);
    if (!target) return sendError(res, 404, 'Materia no encontrada.');
    await db
      .update(subjects)
      .set({ active: false, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(eq(subjects.id, id));
    await logAudit({
      entityType: 'SUBJECT',
      entityId: id,
      action: 'ELIMINAR',
      previousValue: `${target.code} — ${target.name} (${target.area})`,
      newValue: 'Inactiva',
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudo eliminar la materia.', err);
  }
});

const userCreateSchema = z.object({
  email: z.string().email().optional(),
  firstName: z.string().trim().min(2).optional(),
  lastName: z.string().trim().min(2).optional(),
  fullName: z.string().min(3).optional(),
  documentNumber: z.string().min(4),
  role: z.enum(['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE', 'ADMIN']),
  specialty: z.string().optional().default(''),
  campusId: z.number().int().positive().nullable().optional(),
  shift: z.string().optional().default('Mañana'),
  assignedCourseId: z.number().int().positive().nullable().optional(),
  assignedGradeId: z.number().int().positive().nullable().optional(),
  courseId: z.number().int().positive().optional(),
  password: z.string().min(6).optional(),
});

apiRouter.post('/academic/users', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const parsed = userCreateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de usuario inválidos.');
  try {
    const actor = req.appUser!;
    const targetRole = normalizeRole(parsed.data.role);
    // Coordinador can ONLY create ESTUDIANTE inside their own campus!
    if (!isRector(actor)) {
      if (targetRole !== 'ESTUDIANTE') {
        return sendError(res, 403, 'El Coordinador solo puede agregar estudiantes.');
      }
      if (parsed.data.campusId && parsed.data.campusId !== actor.campusId) {
        return sendError(res, 403, 'El Coordinador solo puede agregar estudiantes en su propia sede.');
      }
    }

    const effectiveCampusId = isRector(actor) ? (parsed.data.campusId ?? null) : actor.campusId;
    const rawFull = (parsed.data.fullName || `${parsed.data.firstName ?? ''} ${parsed.data.lastName ?? ''}`).trim();
    const parts = rawFull.split(/\s+/).filter(Boolean);
    const firstName = parsed.data.firstName || parts[0] || '';
    const lastName = parsed.data.lastName || parts.slice(1).join(' ') || '';
    const fullName = `${firstName} ${lastName}`.trim();
    const email = (parsed.data.email || `${targetRole.toLowerCase()}.${parsed.data.documentNumber}@gabrielamistral.edu.co`).toLowerCase().trim();

    if (parsed.data.courseId) {
      const [c] = await db.select().from(courses).where(eq(courses.id, parsed.data.courseId)).limit(1);
      if (!c) return sendError(res, 400, 'Curso no encontrado.');
      if (!isRector(actor) && c.campusId !== actor.campusId) {
        return sendError(res, 403, 'No puedes matricular estudiantes en cursos de otra sede.');
      }
    }

    let resolvedAssignedCourseId: number | null = null;
    let resolvedAssignedGradeId: number | null = null;
    if (targetRole === 'DOCENTE') {
      if (parsed.data.assignedCourseId) {
        const [dirCourse] = await db
          .select()
          .from(courses)
          .where(and(eq(courses.id, parsed.data.assignedCourseId), eq(courses.active, true)))
          .limit(1);
        if (!dirCourse) return sendError(res, 400, 'El curso seleccionado para dirección no existe o está inactivo.');
        resolvedAssignedCourseId = dirCourse.id;
        resolvedAssignedGradeId = dirCourse.gradeId;
      } else {
        resolvedAssignedCourseId = null;
        resolvedAssignedGradeId = parsed.data.assignedGradeId ?? null;
      }
    }

    const [created] = await db
      .insert(users)
      .values({
        uid: `usr-${parsed.data.documentNumber}-${Date.now()}`,
        email,
        firstName,
        lastName,
        fullName,
        documentNumber: parsed.data.documentNumber.trim(),
        role: targetRole,
        specialty: parsed.data.specialty,
        campusId: effectiveCampusId,
        shift: parsed.data.shift,
        assignedCourseId: resolvedAssignedCourseId,
        assignedGradeId: resolvedAssignedGradeId,
        passwordHash: parsed.data.password ? hashPassword(parsed.data.password) : null,
        mustChangePassword: Boolean(parsed.data.password),
        updatedBy: actor.email,
      })
      .returning({
        id: users.id,
        uid: users.uid,
        email: users.email,
        firstName: users.firstName,
        lastName: users.lastName,
        fullName: users.fullName,
        documentNumber: users.documentNumber,
        role: users.role,
        specialty: users.specialty,
        campusId: users.campusId,
        shift: users.shift,
        assignedCourseId: users.assignedCourseId,
        assignedGradeId: users.assignedGradeId,
        active: users.active,
      });

    if (targetRole === 'ESTUDIANTE' && parsed.data.courseId) {
      await db.insert(enrollments).values({
        studentUserId: created.id,
        courseId: parsed.data.courseId,
        academicYear: 2026,
        status: 'ACTIVA',
        enrolledAt: new Date().toISOString().slice(0, 10),
        updatedBy: actor.email,
      });
    }

    await logAudit({
      entityType: 'USER',
      entityId: created.id,
      studentUserId: targetRole === 'ESTUDIANTE' ? created.id : null,
      action: 'CREAR',
      newValue: `${created.fullName} (${targetRole})`,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el usuario (verifica que el correo/documento no esté duplicado).', err);
  }
});

apiRouter.patch('/academic/users/:id', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const schema = z.object({
    firstName: z.string().trim().min(2).optional(),
    lastName: z.string().trim().min(2).optional(),
    fullName: z.string().trim().min(3).optional(),
    documentNumber: z.string().trim().min(4).optional(),
    email: z.string().email().optional(),
    role: z.enum(['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE', 'ADMIN']).optional(),
    specialty: z.string().optional(),
    campusId: z.number().int().positive().nullable().optional(),
    shift: z.string().optional(),
    assignedCourseId: z.number().int().positive().nullable().optional(),
    assignedGradeId: z.number().int().positive().nullable().optional(),
    courseId: z.number().int().positive().optional(),
    active: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const actor = req.appUser!;
    const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!target) return sendError(res, 404, 'Usuario no encontrado.');
    if (!canManageUserRecord(actor, target)) {
      return sendError(res, 403, 'No tienes permisos para modificar este usuario.');
    }
    if (target.id === actor.id && parsed.data.active === false) {
      return sendError(res, 400, 'No puedes desactivar tu propia cuenta.');
    }
    if (!isRector(actor) && (parsed.data.role || (parsed.data.campusId !== undefined && parsed.data.campusId !== target.campusId))) {
      return sendError(res, 403, 'Solo el Rector puede cambiar cargo o sede.');
    }

    if (parsed.data.documentNumber && parsed.data.documentNumber !== target.documentNumber) {
      const [dup] = await db.select({ id: users.id }).from(users).where(eq(users.documentNumber, parsed.data.documentNumber)).limit(1);
      if (dup && dup.id !== id) {
        return sendError(res, 400, `El documento "${parsed.data.documentNumber}" ya está registrado en otro usuario.`);
      }
    }

    if (parsed.data.email && parsed.data.email.toLowerCase() !== target.email.toLowerCase()) {
      const [dupEmail] = await db.select({ id: users.id }).from(users).where(eq(users.email, parsed.data.email.toLowerCase())).limit(1);
      if (dupEmail && dupEmail.id !== id) {
        return sendError(res, 400, `El correo "${parsed.data.email}" ya está registrado en otro usuario.`);
      }
    }

    // Optional course reassignment for ESTUDIANTE
    let destCourse: typeof courses.$inferSelect | null = null;
    if (parsed.data.courseId !== undefined && normalizeRole(parsed.data.role ?? target.role) === 'ESTUDIANTE') {
      const [c] = await db.select().from(courses).where(and(eq(courses.id, parsed.data.courseId), eq(courses.active, true))).limit(1);
      if (!c) return sendError(res, 400, 'Curso destino no encontrado o inactivo.');
      if (!isRector(actor)) {
        if (c.campusId !== actor.campusId) {
          return sendError(res, 403, 'No puedes matricular o trasladar estudiantes a cursos de otra sede.');
        }
        const [activeEnr] = await db
          .select()
          .from(enrollments)
          .where(and(eq(enrollments.studentUserId, id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
          .limit(1);
        if (activeEnr && activeEnr.courseId !== c.id) {
          const [curCourse] = await db.select().from(courses).where(eq(courses.id, activeEnr.courseId)).limit(1);
          if (curCourse && curCourse.shift.toLowerCase() !== c.shift.toLowerCase()) {
            return sendError(res, 403, 'Solo el Rector puede cambiar la jornada del estudiante.');
          }
        }
      }
      destCourse = c;
    }

    const patch: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date(),
      updatedBy: actor.email,
    };
    if (parsed.data.firstName !== undefined) patch.firstName = parsed.data.firstName;
    if (parsed.data.lastName !== undefined) patch.lastName = parsed.data.lastName;
    if (parsed.data.fullName !== undefined) patch.fullName = parsed.data.fullName;
    if (parsed.data.firstName || parsed.data.lastName) {
      patch.fullName = `${parsed.data.firstName ?? target.firstName} ${parsed.data.lastName ?? target.lastName}`.trim();
    }
    if (parsed.data.documentNumber !== undefined) patch.documentNumber = parsed.data.documentNumber;
    if (parsed.data.email !== undefined) patch.email = parsed.data.email.toLowerCase();
    if (parsed.data.role !== undefined) patch.role = normalizeRole(parsed.data.role);
    if (parsed.data.specialty !== undefined) patch.specialty = parsed.data.specialty;
    if (parsed.data.campusId !== undefined) patch.campusId = parsed.data.campusId;
    if (parsed.data.shift !== undefined) patch.shift = parsed.data.shift;
    if (parsed.data.assignedCourseId !== undefined) {
      if (parsed.data.assignedCourseId === null) {
        patch.assignedCourseId = null;
        patch.assignedGradeId = null;
      } else {
        const [dirCourse] = await db
          .select()
          .from(courses)
          .where(and(eq(courses.id, parsed.data.assignedCourseId), eq(courses.active, true)))
          .limit(1);
        if (!dirCourse) {
          return sendError(res, 400, 'El curso seleccionado para dirección no existe o está inactivo.');
        }
        patch.assignedCourseId = dirCourse.id;
        patch.assignedGradeId = dirCourse.gradeId;
      }
    } else if (parsed.data.assignedGradeId !== undefined) {
      patch.assignedGradeId = parsed.data.assignedGradeId;
    }
    if (parsed.data.role !== undefined && normalizeRole(parsed.data.role) !== 'DOCENTE') {
      patch.assignedCourseId = null;
      patch.assignedGradeId = null;
    }
    if (parsed.data.active !== undefined) patch.active = parsed.data.active;
    if (destCourse) {
      patch.campusId = isRector(actor) ? destCourse.campusId : actor.campusId;
      patch.shift = destCourse.shift;
    }

    const [updated] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, id))
      .returning({
        id: users.id,
        uid: users.uid,
        email: users.email,
        firstName: users.firstName,
        lastName: users.lastName,
        fullName: users.fullName,
        documentNumber: users.documentNumber,
        role: users.role,
        specialty: users.specialty,
        campusId: users.campusId,
        shift: users.shift,
        assignedCourseId: users.assignedCourseId,
        assignedGradeId: users.assignedGradeId,
        active: users.active,
      });

    if (destCourse) {
      const [activeEnr] = await db
        .select()
        .from(enrollments)
        .where(and(eq(enrollments.studentUserId, id), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        .limit(1);
      if (!activeEnr) {
        await db.insert(enrollments).values({
          studentUserId: id,
          courseId: destCourse.id,
          academicYear: destCourse.academicYear,
          status: 'ACTIVA',
          enrolledAt: new Date().toISOString().slice(0, 10),
          updatedBy: actor.email,
        });
      } else if (activeEnr.courseId !== destCourse.id) {
        await db
          .update(enrollments)
          .set({ status: 'TRASLADADA', active: false, updatedAt: new Date(), updatedBy: actor.email })
          .where(eq(enrollments.id, activeEnr.id));
        await db.insert(enrollments).values({
          studentUserId: id,
          courseId: destCourse.id,
          academicYear: destCourse.academicYear,
          status: 'ACTIVA',
          enrolledAt: new Date().toISOString().slice(0, 10),
          updatedBy: actor.email,
        });
        await db.insert(transfers).values({
          studentUserId: id,
          fromCourseId: activeEnr.courseId,
          toCourseId: destCourse.id,
          transferType: 'TRASLADO_CURSO',
          academicYear: destCourse.academicYear,
          reason: 'Actualización de curso desde gestión de usuarios',
          snapshotJson: JSON.stringify({
            fromCourseId: activeEnr.courseId,
            toCourseId: destCourse.id,
            updatedBy: actor.email,
          }),
          performedBy: actor.id,
        });
      }
    }

    if (parsed.data.active === false) {
      await db.delete(userSessions).where(eq(userSessions.userId, id));
    }

    await logAudit({
      entityType: 'USER',
      entityId: id,
      action: parsed.data.active === false ? 'DESACTIVAR' : parsed.data.active === true ? 'REACTIVAR' : 'ACTUALIZAR',
      newValue: JSON.stringify(parsed.data),
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el usuario.', err);
  }
});

apiRouter.delete('/academic/users/:id', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!id) return sendError(res, 400, 'ID inválido.');
  try {
    const actor = req.appUser!;
    const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!target) return sendError(res, 404, 'Usuario no encontrado.');
    if (target.id === actor.id) {
      return sendError(res, 400, 'No puedes eliminar tu propia cuenta.');
    }
    if (!canManageUserRecord(actor, target)) {
      return sendError(res, 403, 'No tienes permisos para eliminar este usuario.');
    }
    await db.update(users).set({ active: false, updatedAt: new Date(), updatedBy: actor.email }).where(eq(users.id, id));
    await db.delete(userSessions).where(eq(userSessions.userId, id));
    await logAudit({
      entityType: 'USER',
      entityId: id,
      action: 'ELIMINAR',
      previousValue: target.fullName,
      newValue: 'Inactivo',
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudo eliminar el usuario.', err);
  }
});

const assignmentSchema = z.object({
  teacherUserId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  courseId: z.number().int().positive(),
  academicYear: z.number().int().default(2026),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/assignments', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const parsed = assignmentSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de asignación inválidos.');
  try {
    const actor = req.appUser!;
    const [course] = await db.select().from(courses).where(and(eq(courses.id, parsed.data.courseId), eq(courses.active, true))).limit(1);
    if (!course) return sendError(res, 404, 'Curso no encontrado o inactivo.');
    if (!isRector(actor) && !canCoordinatorAccessCampusShift(actor, course.campusId, course.shift)) {
      return sendError(res, 403, 'Solo puedes asignar docentes a cursos de tus sedes y jornadas asignadas.');
    }

    const [teacher] = await db.select().from(users).where(and(eq(users.id, parsed.data.teacherUserId), eq(users.active, true))).limit(1);
    if (!teacher || normalizeRole(teacher.role) !== 'DOCENTE') {
      return sendError(res, 400, 'El usuario seleccionado no es un docente activo.');
    }

    const [subject] = await db.select().from(subjects).where(and(eq(subjects.id, parsed.data.subjectId), eq(subjects.active, true))).limit(1);
    if (!subject) return sendError(res, 404, 'Materia no encontrada o inactiva.');

    const existing = await db
      .select()
      .from(teacherAssignments)
      .where(
        and(
          eq(teacherAssignments.teacherUserId, parsed.data.teacherUserId),
          eq(teacherAssignments.subjectId, parsed.data.subjectId),
          eq(teacherAssignments.courseId, parsed.data.courseId)
        )
      )
      .limit(1);

    if (existing.length > 0) {
      if (existing[0].active) {
        return sendError(res, 409, 'Este docente ya tiene asignada esta materia en el curso seleccionado.');
      }
      const [reactivated] = await db
        .update(teacherAssignments)
        .set({ active: true, academicYear: parsed.data.academicYear, updatedAt: new Date(), updatedBy: actor.email })
        .where(eq(teacherAssignments.id, existing[0].id))
        .returning();
      await logAudit({
        entityType: 'ASSIGNMENT',
        entityId: reactivated.id,
        courseId: reactivated.courseId,
        action: 'REACTIVAR',
        newValue: `${teacher.fullName} · ${subject.name} · Curso ${course.code}`,
        performedBy: actor.id,
        performedByEmail: actor.email,
      });
      return res.status(200).json(reactivated);
    }

    const [created] = await db
      .insert(teacherAssignments)
      .values({ ...parsed.data, active: true, updatedBy: actor.email })
      .returning();
    await logAudit({
      entityType: 'ASSIGNMENT',
      entityId: created.id,
      courseId: created.courseId,
      action: 'CREAR',
      newValue: `${teacher.fullName} · ${subject.name} · Curso ${course.code}`,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la asignación.', err);
  }
});

apiRouter.patch('/academic/assignments/:id', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = assignmentSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, id)).limit(1);
    if (!existing) return sendError(res, 404, 'Asignación no encontrada.');

    const targetCourseId = parsed.data.courseId ?? existing.courseId;
    const [targetCourse] = await db.select().from(courses).where(eq(courses.id, targetCourseId)).limit(1);
    const [originCourse] = await db.select().from(courses).where(eq(courses.id, existing.courseId)).limit(1);
    if (!isRector(actor)) {
      if (!originCourse || !canCoordinatorAccessCampusShift(actor, originCourse.campusId, originCourse.shift)) {
        return sendError(res, 403, 'Esta asignación no pertenece a tus sedes y jornadas.');
      }
      if (!targetCourse || !canCoordinatorAccessCampusShift(actor, targetCourse.campusId, targetCourse.shift)) {
        return sendError(res, 403, 'No puedes mover la asignación a un curso fuera de tus sedes y jornadas.');
      }
    }

    const [updated] = await db
      .update(teacherAssignments)
      .set({ ...parsed.data, updatedAt: new Date(), updatedBy: actor.email })
      .where(eq(teacherAssignments.id, id))
      .returning();
    await logAudit({
      entityType: 'ASSIGNMENT',
      entityId: id,
      courseId: updated.courseId,
      action: parsed.data.active === false ? 'DESACTIVAR' : parsed.data.active === true ? 'REACTIVAR' : 'ACTUALIZAR',
      newValue: JSON.stringify(parsed.data),
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar la asignación.', err);
  }
});

apiRouter.delete('/academic/assignments/:id', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!id) return sendError(res, 400, 'ID de asignación inválido.');
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, id)).limit(1);
    if (!existing) return sendError(res, 404, 'Asignación no encontrada.');
    const [course] = await db.select().from(courses).where(eq(courses.id, existing.courseId)).limit(1);
    if (!isRector(actor) && (!course || !canCoordinatorAccessCampusShift(actor, course.campusId, course.shift))) {
      return sendError(res, 403, 'No puedes retirar asignaciones fuera de tus sedes y jornadas.');
    }
    await db
      .update(teacherAssignments)
      .set({ active: false, updatedAt: new Date(), updatedBy: actor.email })
      .where(eq(teacherAssignments.id, id));
    await logAudit({
      entityType: 'ASSIGNMENT',
      entityId: id,
      courseId: existing.courseId,
      action: 'ELIMINAR',
      newValue: `Retirada asignación docente:${existing.teacherUserId} materia:${existing.subjectId}`,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudo eliminar la asignación.', err);
  }
});

// Director de curso opcional (Rector y Coordinador dentro de su sede/jornada)
apiRouter.patch('/academic/courses/:courseId/director', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const courseId = Number(req.params.courseId);
  const schema = z.object({ teacherUserId: z.number().int().positive().nullable() });
  const parsed = schema.safeParse(req.body);
  if (!courseId || !parsed.success) return sendError(res, 400, 'Datos inválidos para director de curso.');
  try {
    const actor = req.appUser!;
    const [course] = await db.select().from(courses).where(and(eq(courses.id, courseId), eq(courses.active, true))).limit(1);
    if (!course) return sendError(res, 404, 'Curso no encontrado o inactivo.');
    if (!isRector(actor) && !canCoordinatorAccessCampusShift(actor, course.campusId, course.shift)) {
      return sendError(res, 403, 'No tienes permisos para asignar director en este curso.');
    }

    let nextTeacher: typeof users.$inferSelect | null = null;
    if (parsed.data.teacherUserId) {
      const [t] = await db.select().from(users).where(and(eq(users.id, parsed.data.teacherUserId), eq(users.active, true))).limit(1);
      if (!t || normalizeRole(t.role) !== 'DOCENTE') {
        return sendError(res, 400, 'El usuario seleccionado no es un docente activo.');
      }
      nextTeacher = t;
    }

    // Clear previous director(s) of this course
    await db
      .update(users)
      .set({ assignedCourseId: null, assignedGradeId: null, updatedAt: new Date(), updatedBy: actor.email })
      .where(and(eq(users.role, 'DOCENTE'), eq(users.assignedCourseId, courseId)));

    if (nextTeacher) {
      await db
        .update(users)
        .set({ assignedCourseId: course.id, assignedGradeId: course.gradeId, updatedAt: new Date(), updatedBy: actor.email })
        .where(eq(users.id, nextTeacher.id));
    }

    await logAudit({
      entityType: 'COURSE_DIRECTOR',
      entityId: course.id,
      courseId: course.id,
      action: nextTeacher ? 'ASIGNAR_DIRECTOR' : 'RETIRAR_DIRECTOR',
      newValue: nextTeacher ? `${nextTeacher.fullName} → Curso ${course.code}` : `Curso ${course.code} sin director`,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.json({ ok: true, courseId: course.id, teacherUserId: nextTeacher?.id ?? null });
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el director del curso.', err);
  }
});

// Multi-sede / jornada assignments for Coordinators (RECTOR ONLY)
const coordAssignSchema = z.object({
  coordinatorUserId: z.number().int().positive(),
  campusId: z.number().int().positive(),
  shift: z.enum(['Mañana', 'Tarde', 'Noche', 'Única', 'Todas']),
});

apiRouter.get('/academic/coordinator-assignments', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  try {
    const actor = req.appUser!;
    const rows = isRector(actor)
      ? await db.select().from(coordinatorAssignments).orderBy(coordinatorAssignments.coordinatorUserId, coordinatorAssignments.campusId)
      : await db.select().from(coordinatorAssignments).where(eq(coordinatorAssignments.coordinatorUserId, actor.id));
    res.json(rows);
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar las asignaciones de coordinadores.', err);
  }
});

apiRouter.post('/academic/coordinator-assignments', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = coordAssignSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Selecciona coordinador, sede y jornada válidos.');
  try {
    const actor = req.appUser!;
    const [coord] = await db.select().from(users).where(and(eq(users.id, parsed.data.coordinatorUserId), eq(users.active, true))).limit(1);
    if (!coord || normalizeRole(coord.role) !== 'COORDINADOR') {
      return sendError(res, 400, 'El usuario seleccionado no es un coordinador activo.');
    }
    const [campus] = await db.select().from(campuses).where(and(eq(campuses.id, parsed.data.campusId), eq(campuses.active, true))).limit(1);
    if (!campus) return sendError(res, 404, 'Sede no encontrada o inactiva.');

    const existing = await db
      .select()
      .from(coordinatorAssignments)
      .where(
        and(
          eq(coordinatorAssignments.coordinatorUserId, parsed.data.coordinatorUserId),
          eq(coordinatorAssignments.campusId, parsed.data.campusId),
          eq(coordinatorAssignments.shift, parsed.data.shift)
        )
      )
      .limit(1);

    let saved: typeof coordinatorAssignments.$inferSelect;
    if (existing.length > 0) {
      if (existing[0].active) {
        return sendError(res, 409, 'El coordinador ya tiene asignada esta sede y jornada.');
      }
      const [reactivated] = await db
        .update(coordinatorAssignments)
        .set({ active: true, updatedAt: new Date(), updatedBy: actor.email })
        .where(eq(coordinatorAssignments.id, existing[0].id))
        .returning();
      saved = reactivated;
    } else {
      const [created] = await db
        .insert(coordinatorAssignments)
        .values({ ...parsed.data, active: true, updatedBy: actor.email })
        .returning();
      saved = created;
    }

    // Keep legacy campusId populated if empty
    if (!coord.campusId) {
      await db.update(users).set({ campusId: campus.id, shift: parsed.data.shift === 'Todas' ? 'Mañana' : parsed.data.shift, updatedAt: new Date(), updatedBy: actor.email }).where(eq(users.id, coord.id));
    }

    await logAudit({
      entityType: 'COORDINATOR_ASSIGNMENT',
      entityId: saved.id,
      action: 'ASIGNAR_SEDE_JORNADA',
      newValue: `${coord.fullName} → ${campus.name} (${parsed.data.shift})`,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.status(201).json(saved);
  } catch (err) {
    sendError(res, 500, 'No se pudo asignar la sede y jornada al coordinador.', err);
  }
});

apiRouter.delete('/academic/coordinator-assignments/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!id) return sendError(res, 400, 'ID inválido.');
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(coordinatorAssignments).where(eq(coordinatorAssignments.id, id)).limit(1);
    if (!existing) return sendError(res, 404, 'Asignación no encontrada.');
    await db
      .update(coordinatorAssignments)
      .set({ active: false, updatedAt: new Date(), updatedBy: actor.email })
      .where(eq(coordinatorAssignments.id, id));
    await logAudit({
      entityType: 'COORDINATOR_ASSIGNMENT',
      entityId: id,
      action: 'RETIRAR_SEDE_JORNADA',
      newValue: `Coordinador:${existing.coordinatorUserId} Sede:${existing.campusId} Jornada:${existing.shift}`,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudo retirar la asignación del coordinador.', err);
  }
});

const enrollmentSchema = z.object({
  studentUserId: z.number().int().positive(),
  courseId: z.number().int().positive(),
  academicYear: z.number().int().default(2026),
  active: z.boolean().optional(),
});

apiRouter.post('/academic/enrollments', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = enrollmentSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de matrícula inválidos.');
  try {
    const [created] = await db
      .insert(enrollments)
      .values({
        studentUserId: parsed.data.studentUserId,
        courseId: parsed.data.courseId,
        academicYear: parsed.data.academicYear,
        status: 'ACTIVA',
        enrolledAt: new Date().toISOString().slice(0, 10),
        updatedBy: req.appUser!.email,
      })
      .returning();
    await logAudit({ entityType: 'ENROLLMENT', entityId: created.id, studentUserId: created.studentUserId, courseId: created.courseId, action: 'CREAR', newValue: `Curso ID ${created.courseId}`, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo registrar la matrícula.', err);
  }
});

// ---------- GRADING MODELS ----------

const gradingModelSchema = z.object({
  institutionId: z.number().int().positive(),
  name: z.string().min(3),
  description: z.string().optional().default(''),
  scaleMin: z.number().min(0).max(4),
  scaleMax: z.number().min(1).max(10),
  passThreshold: z.number().min(0).max(10),
  roundDecimals: z.number().int().min(0).max(3),
  roundMode: z.enum(['ROUND', 'TRUNCATE', 'CEIL_HALF']),
  proceduralWeight: z.number().min(0).max(100),
  attitudinalWeight: z.number().min(0).max(100),
  autoWeight: z.number().min(0).max(100),
  heteroWeight: z.number().min(0).max(100),
  coWeight: z.number().min(0).max(100),
  heteroStartValue: z.number().min(1).max(10),
  heteroMinFloor: z.number().min(0).max(10),
  autoAdjustmentMode: z.enum(['CAP_BY_HETERO', 'WEIGHTED_AVG', 'MIN_WITH_HETERO']),
  autoHeteroAlpha: z.number().min(0).max(1),
  trafficGreenDelta: z.number().min(-2).max(2),
  trafficYellowDelta: z.number().min(-2).max(2),
  trafficRedDelta: z.number().min(-2).max(2),
  isDefault: z.boolean().optional(),
  active: z.boolean().optional(),
});

apiRouter.post('/grading-models', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const parsed = gradingModelSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Parámetros del modelo inválidos.');
  if (Math.abs(parsed.data.proceduralWeight + parsed.data.attitudinalWeight - 100) > 0.1) {
    return sendError(res, 400, 'Los pesos procedimental y actitudinal deben sumar 100%.');
  }
  try {
    const [created] = await db.insert(gradingModels).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    await logAudit({ entityType: 'GRADING_MODEL', entityId: created.id, action: 'CREAR', newValue: created.name, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el modelo de calificación.', err);
  }
});

apiRouter.patch('/grading-models/:id', requireAuth, requireRoles('RECTOR'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const parsed = gradingModelSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) return sendError(res, 400, 'Datos inválidos.');
  try {
    const [prev] = await db.select().from(gradingModels).where(eq(gradingModels.id, id)).limit(1);
    if (!prev) return sendError(res, 404, 'Modelo no encontrado.');
    const [updated] = await db.update(gradingModels).set({ ...parsed.data, updatedAt: new Date(), updatedBy: req.appUser!.email }).where(eq(gradingModels.id, id)).returning();
    await logAudit({ entityType: 'GRADING_MODEL', entityId: id, action: 'ACTUALIZAR', previousValue: JSON.stringify({ proceduralWeight: prev.proceduralWeight, attitudinalWeight: prev.attitudinalWeight, passThreshold: prev.passThreshold }), newValue: JSON.stringify(parsed.data), performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el modelo.', err);
  }
});

// ---------- GRADEBOOK & PROCEDURAL ----------

apiRouter.get('/gradebook', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const assignmentId = Number(req.query.assignmentId || 0);
  const periodId = Number(req.query.periodId || 0);
  if (!assignmentId || !periodId) return sendError(res, 400, 'Se requiere assignmentId y periodId.');
  try {
    const gb = await computeAssignmentGradebook(assignmentId, periodId);
    if (!gb) return sendError(res, 404, 'Asignación no encontrada.');
    res.json(gb);
  } catch (err) {
    sendError(res, 500, 'No se pudo calcular la planilla.', err);
  }
});

const activitySchema = z.object({
  assignmentId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  name: z.string().min(2),
  activityType: z.enum(['ACTIVIDAD', 'EVALUACION', 'TAREA', 'QUIZ', 'TALLER', 'DIAGNOSTICO']),
  dueDate: z.string().min(8),
  weightPercent: z.number().min(0.1).max(100).optional(),
  observations: z.string().optional().default(''),
});

apiRouter.post('/procedural/activities', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const parsed = activitySchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de actividad inválidos.');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'No tienes permisos sobre esta asignación.');
  }
  try {
    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, parsed.data.assignmentId)).limit(1);
    const [created] = await db
      .insert(proceduralActivities)
      .values({
        assignmentId: parsed.data.assignmentId,
        periodId: parsed.data.periodId,
        name: parsed.data.name,
        activityType: parsed.data.activityType,
        dueDate: parsed.data.dueDate,
        weightPercent: parsed.data.weightPercent ?? 100,
        observations: parsed.data.observations,
        updatedBy: req.appUser!.email,
      })
      .returning();

    const weights = await rebalanceProceduralWeights(parsed.data.assignmentId, parsed.data.periodId);
    const [refreshed] = await db.select().from(proceduralActivities).where(eq(proceduralActivities.id, created.id)).limit(1);

    await logAudit({
      entityType: 'PROCEDURAL_ACTIVITY',
      entityId: created.id,
      courseId: asg?.courseId ?? null,
      action: 'CREAR',
      newValue: `${created.name} (porcentaje equitativo automático: ${refreshed?.weightPercent ?? weights[weights.length - 1] ?? 100}%)`,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.status(201).json(refreshed ?? created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la actividad.', err);
  }
});

apiRouter.delete('/procedural/activities/:id', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const activityId = Number(req.params.id);
  const reason = String(req.body?.reason ?? req.query.reason ?? '').trim();
  if (!activityId) return sendError(res, 400, 'ID de actividad inválido.');
  try {
    const [act] = await db
      .select()
      .from(proceduralActivities)
      .where(and(eq(proceduralActivities.id, activityId), eq(proceduralActivities.active, true)))
      .limit(1);
    if (!act) return sendError(res, 404, 'Actividad no encontrada o ya eliminada.');
    if (!(await assertTeacherOwnsAssignment(req, act.assignmentId))) {
      return sendError(res, 403, 'No tienes permisos para eliminar esta actividad.');
    }

    const actor = req.appUser!;
    const actorRole = normalizeRole(actor.role);
    if (actorRole === 'RECTOR' && reason.length < 10) {
      return sendError(
        res,
        400,
        'Como Rector, debes indicar una justificación de al menos 10 caracteres para eliminar esta actividad.'
      );
    }

    await db
      .update(proceduralActivities)
      .set({ active: false, updatedAt: new Date(), updatedBy: actor.email })
      .where(eq(proceduralActivities.id, act.id));

    await rebalanceProceduralWeights(act.assignmentId, act.periodId);

    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, act.assignmentId)).limit(1);
    const [course] = asg
      ? await db.select().from(courses).where(eq(courses.id, asg.courseId)).limit(1)
      : [undefined];
    const [subject] = asg
      ? await db.select().from(subjects).where(eq(subjects.id, asg.subjectId)).limit(1)
      : [undefined];

    await logAudit({
      entityType: 'PROCEDURAL_ACTIVITY',
      entityId: act.id,
      courseId: asg?.courseId ?? null,
      action: 'ELIMINAR_ACTIVIDAD',
      previousValue: `${act.name} (${act.weightPercent}%)`,
      newValue: 'Eliminada (porcentajes recalculados equitativamente)',
      reason: reason || 'Eliminada por el docente desde la planilla SIEE',
      performedBy: actor.id,
      performedByEmail: actor.email,
    });

    let notifiedCount = 0;
    if (actorRole === 'RECTOR' && asg && course) {
      const recipients = await findCourseNotificationRecipients(asg.courseId, asg.teacherUserId);
      const entries = recipients
        .filter((r) => r.userId !== actor.id)
        .map((r) => ({
          recipientUserId: r.userId,
          recipientRole: r.role,
          type: 'RECTOR_ACTIVITY_DELETE',
          title: `Actividad eliminada por Rectoría — Curso ${course.code}`,
          message: `El Rector ${actor.fullName} eliminó la actividad "${act.name}" de ${subject?.name ?? 'la materia'} en el curso ${course.code}. Los porcentajes de las notas restantes fueron recalculados equitativamente.`,
          justification: reason,
          previousScore: act.name,
          newScore: 'Eliminada',
          studentUserId: null,
          studentName: '',
          courseId: course.id,
          courseCode: course.code,
          subjectId: subject?.id ?? null,
          subjectName: subject?.name ?? '',
          assignmentId: asg.id,
          periodId: act.periodId,
          activityId: act.id,
          activityName: act.name,
          performedByUserId: actor.id,
          performedByName: actor.fullName,
          performedByEmail: actor.email,
        }));
      await createNotificationsBatch(entries);
      notifiedCount = entries.length;
    }

    res.json({ ok: true, id: act.id, notifiedCount });
  } catch (err) {
    sendError(res, 500, 'No se pudo eliminar la actividad.', err);
  }
});

apiRouter.post('/procedural/activities/rebalance', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const assignmentId = Number(req.body?.assignmentId || 0);
  const periodId = Number(req.body?.periodId || 0);
  if (!assignmentId || !periodId) return sendError(res, 400, 'Indica asignación y periodo.');
  if (!(await assertTeacherOwnsAssignment(req, assignmentId))) {
    return sendError(res, 403, 'No tienes permisos sobre esta asignación.');
  }
  try {
    const weights = await rebalanceProceduralWeights(assignmentId, periodId);
    res.json({ ok: true, weights });
  } catch (err) {
    sendError(res, 500, 'No se pudieron recalcular los porcentajes.', err);
  }
});

apiRouter.put('/procedural/scores', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    activityId: z.number().int().positive(),
    studentUserId: z.number().int().positive(),
    score: z.number().min(0).max(10),
    observations: z.string().optional().default(''),
    reason: z.string().optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Nota inválida.');
  try {
    const actor = req.appUser!;
    const actorRole = normalizeRole(actor.role);
    const reasonText = parsed.data.reason.trim();

    if (actorRole === 'RECTOR' && reasonText.length < 10) {
      return sendError(
        res,
        400,
        'Como Rector, debes escribir una justificación detallada (mínimo 10 caracteres) para cambiar o registrar una nota.'
      );
    }

    const [act] = await db.select().from(proceduralActivities).where(eq(proceduralActivities.id, parsed.data.activityId)).limit(1);
    if (!act || !act.active) return sendError(res, 404, 'Actividad no encontrada o eliminada.');
    if (!(await assertTeacherOwnsAssignment(req, act.assignmentId))) {
      return sendError(res, 403, 'No tienes permisos sobre esta asignación.');
    }

    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, act.assignmentId)).limit(1);
    const model = asg ? await resolveGradingModelForCourse(asg.courseId) : { scaleMin: 1, scaleMax: 5 };
    if (parsed.data.score < model.scaleMin || parsed.data.score > model.scaleMax) {
      return sendError(res, 400, `La nota debe estar entre ${model.scaleMin} y ${model.scaleMax}.`);
    }

    const [existing] = await db
      .select()
      .from(proceduralScores)
      .where(and(eq(proceduralScores.activityId, parsed.data.activityId), eq(proceduralScores.studentUserId, parsed.data.studentUserId)))
      .limit(1);

    const [saved] = await db
      .insert(proceduralScores)
      .values({
        activityId: parsed.data.activityId,
        studentUserId: parsed.data.studentUserId,
        score: parsed.data.score,
        observations: parsed.data.observations,
        updatedBy: actor.email,
      })
      .onConflictDoUpdate({
        target: [proceduralScores.activityId, proceduralScores.studentUserId],
        set: {
          score: parsed.data.score,
          observations: parsed.data.observations,
          updatedAt: new Date(),
          updatedBy: actor.email,
        },
      })
      .returning();

    const prevLabel = existing ? existing.score.toFixed(1) : 'Sin nota';
    const nextLabel = parsed.data.score.toFixed(1);
    const finalReason = reasonText || 'Registro o ajuste de nota procedimental';

    await logAudit({
      entityType: 'PROCEDURAL_SCORE',
      entityId: `${parsed.data.activityId}:${parsed.data.studentUserId}`,
      studentUserId: parsed.data.studentUserId,
      courseId: asg?.courseId ?? null,
      action: actorRole === 'RECTOR' ? 'AJUSTE_NOTA_RECTOR' : existing ? 'AJUSTE_NOTA' : 'REGISTRO_NOTA',
      previousValue: prevLabel,
      newValue: nextLabel,
      reason: finalReason,
      performedBy: actor.id,
      performedByEmail: actor.email,
    });

    // Notify assigned subject teacher AND coordinator(s) of this course's campus/shift when Rector modifies a score
    let notifiedRecipients: Array<{ fullName: string; role: string }> = [];
    if (actorRole === 'RECTOR' && asg) {
      const [[course], [subject], [student], recipients] = await Promise.all([
        db.select().from(courses).where(eq(courses.id, asg.courseId)).limit(1),
        db.select().from(subjects).where(eq(subjects.id, asg.subjectId)).limit(1),
        db.select().from(users).where(eq(users.id, parsed.data.studentUserId)).limit(1),
        findCourseNotificationRecipients(asg.courseId, asg.teacherUserId),
      ]);

      const entries = recipients
        .filter((r) => r.userId !== actor.id)
        .map((r) => ({
          recipientUserId: r.userId,
          recipientRole: r.role,
          type: 'RECTOR_GRADE_CHANGE',
          title: `Cambio de nota por Rectoría — Curso ${course?.code ?? ''}`,
          message: `El Rector ${actor.fullName} modificó la nota de ${student?.fullName ?? 'un estudiante'} en "${act.name}" (${subject?.name ?? 'Materia'}, Curso ${course?.code ?? '—'}) de ${prevLabel} a ${nextLabel}.`,
          justification: finalReason,
          previousScore: prevLabel,
          newScore: nextLabel,
          studentUserId: parsed.data.studentUserId,
          studentName: student?.fullName ?? '',
          courseId: course?.id ?? null,
          courseCode: course?.code ?? '',
          subjectId: subject?.id ?? null,
          subjectName: subject?.name ?? '',
          assignmentId: asg.id,
          periodId: act.periodId,
          activityId: act.id,
          activityName: act.name,
          performedByUserId: actor.id,
          performedByName: actor.fullName,
          performedByEmail: actor.email,
        }));

      await createNotificationsBatch(entries);
      notifiedRecipients = recipients
        .filter((r) => r.userId !== actor.id)
        .map((r) => ({ fullName: r.fullName, role: r.role }));
    }

    res.json({ ...saved, notifiedRecipients });
  } catch (err) {
    sendError(res, 500, 'No se pudo guardar la nota.', err);
  }
});

// ---------- HETEROEVALUACIÓN ----------

apiRouter.post('/hetero/causes', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    institutionId: z.number().int().positive(),
    code: z.string().min(2).max(12),
    name: z.string().min(3),
    description: z.string().optional().default(''),
    defaultDiscount: z.number().min(-2).max(4),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de causal inválidos.');
  try {
    const [created] = await db
      .insert(heteroCauses)
      .values({ ...parsed.data, code: parsed.data.code.toUpperCase(), updatedBy: req.appUser!.email })
      .returning();
    await logAudit({ entityType: 'HETERO_CAUSE', entityId: created.id, action: 'CREAR', newValue: `${created.name} (-${created.defaultDiscount})`, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la causal.', err);
  }
});

apiRouter.get('/hetero/events', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const assignmentId = Number(req.query.assignmentId || 0);
  const periodId = Number(req.query.periodId || 0);
  try {
    const conditions = [];
    if (assignmentId) conditions.push(eq(heteroEvents.assignmentId, assignmentId));
    if (periodId) conditions.push(eq(heteroEvents.periodId, periodId));
    const rows = await db
      .select({
        id: heteroEvents.id,
        assignmentId: heteroEvents.assignmentId,
        periodId: heteroEvents.periodId,
        studentUserId: heteroEvents.studentUserId,
        studentName: users.fullName,
        causeId: heteroEvents.causeId,
        causeName: heteroCauses.name,
        eventDate: heteroEvents.eventDate,
        classTopic: heteroEvents.classTopic,
        discountApplied: heteroEvents.discountApplied,
        isManualAdjustment: heteroEvents.isManualAdjustment,
        justification: heteroEvents.justification,
        active: heteroEvents.active,
        createdAt: heteroEvents.createdAt,
        createdBy: heteroEvents.createdBy,
      })
      .from(heteroEvents)
      .innerJoin(users, eq(heteroEvents.studentUserId, users.id))
      .leftJoin(heteroCauses, eq(heteroEvents.causeId, heteroCauses.id))
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(heteroEvents.eventDate), desc(heteroEvents.id));
    res.json(rows);
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar los eventos de heteroevaluación.', err);
  }
});

apiRouter.post('/hetero/events', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    periodId: z.number().int().positive(),
    studentUserId: z.number().int().positive(),
    causeId: z.number().int().nullable().optional(),
    eventDate: z.string().min(8),
    classTopic: z.string().optional().default(''),
    discountApplied: z.number().min(-4).max(4),
    isManualAdjustment: z.boolean().optional().default(false),
    justification: z.string().min(3),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de evento inválidos (incluye justificación).');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'No tienes permisos sobre esta asignación.');
  }
  try {
    const [created] = await db.insert(heteroEvents).values({ ...parsed.data, createdBy: req.appUser!.email }).returning();
    await logAudit({
      entityType: 'HETERO_EVENT',
      entityId: created.id,
      studentUserId: created.studentUserId,
      action: parsed.data.isManualAdjustment ? 'AJUSTE_MANUAL_HETERO' : 'CAUSAL_HETERO',
      newValue: `Descuento: ${created.discountApplied} (${created.eventDate})`,
      reason: created.justification,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo registrar el evento.', err);
  }
});

apiRouter.patch('/hetero/events/:id/deactivate', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason ?? 'Anulación justificada por docente');
  try {
    const [ev] = await db.select().from(heteroEvents).where(eq(heteroEvents.id, id)).limit(1);
    if (!ev) return sendError(res, 404, 'Evento no encontrado.');
    if (!(await assertTeacherOwnsAssignment(req, ev.assignmentId))) {
      return sendError(res, 403, 'Sin permisos sobre esta asignación.');
    }
    const [updated] = await db.update(heteroEvents).set({ active: false }).where(eq(heteroEvents.id, id)).returning();
    await logAudit({ entityType: 'HETERO_EVENT', entityId: id, studentUserId: ev.studentUserId, action: 'ANULAR_EVENTO', previousValue: String(ev.discountApplied), newValue: 'Inactivo', reason, performedBy: req.appUser!.id, performedByEmail: req.appUser!.email });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo anular el evento.', err);
  }
});

// ---------- COEVALUACIÓN ----------

apiRouter.get('/coeval', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const assignmentId = Number(req.query.assignmentId || 0);
  const periodId = Number(req.query.periodId || 0);
  if (!assignmentId) return sendError(res, 400, 'assignmentId requerido.');
  try {
    const [inds, recs] = await Promise.all([
      db.select().from(coevalIndicators).where(and(eq(coevalIndicators.assignmentId, assignmentId), eq(coevalIndicators.active, true))),
      db
        .select({
          id: coevalRecords.id,
          indicatorId: coevalRecords.indicatorId,
          indicatorName: coevalIndicators.name,
          studentUserId: coevalRecords.studentUserId,
          recordDate: coevalRecords.recordDate,
          classTopic: coevalRecords.classTopic,
          score: coevalRecords.score,
          observations: coevalRecords.observations,
          createdBy: coevalRecords.createdBy,
        })
        .from(coevalRecords)
        .innerJoin(coevalIndicators, eq(coevalRecords.indicatorId, coevalIndicators.id))
        .where(
          periodId
            ? and(eq(coevalRecords.assignmentId, assignmentId), eq(coevalRecords.periodId, periodId))
            : eq(coevalRecords.assignmentId, assignmentId)
        )
        .orderBy(desc(coevalRecords.recordDate), desc(coevalRecords.id)),
    ]);
    res.json({ indicators: inds, records: recs });
  } catch (err) {
    sendError(res, 500, 'No se pudo consultar coevaluación.', err);
  }
});

apiRouter.post('/coeval/indicators', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    name: z.string().min(3),
    description: z.string().optional().default(''),
    weightPercent: z.number().min(1).max(100),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de indicador inválidos.');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'Sin permisos sobre esta asignación.');
  }
  try {
    const [created] = await db.insert(coevalIndicators).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el indicador.', err);
  }
});

apiRouter.post('/coeval/records', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    periodId: z.number().int().positive(),
    indicatorId: z.number().int().positive(),
    studentUserId: z.number().int().nullable().optional(),
    recordDate: z.string().min(8),
    classTopic: z.string().optional().default(''),
    score: z.number().min(1).max(5),
    observations: z.string().optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Registro de coevaluación inválido.');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'Sin permisos sobre esta asignación.');
  }
  try {
    const [created] = await db.insert(coevalRecords).values({ ...parsed.data, createdBy: req.appUser!.email }).returning();
    await logAudit({
      entityType: 'COEVAL_RECORD',
      entityId: created.id,
      studentUserId: created.studentUserId,
      action: 'REGISTRO_COEVAL',
      newValue: `${created.score} (${created.recordDate})`,
      reason: created.observations || 'Evaluación de disciplina colectiva',
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo guardar el registro.', err);
  }
});

// ---------- AUTOEVALUACIÓN ----------

apiRouter.post('/autoeval/rubrics', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    criterion: z.string().min(3),
    description: z.string().optional().default(''),
    weightPercent: z.number().min(1).max(100),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de rúbrica inválidos.');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'Sin permisos.');
  }
  try {
    const [created] = await db.insert(autoEvalRubrics).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la rúbrica.', err);
  }
});

apiRouter.patch('/autoeval/assignment-toggle', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    periodNumber: z.number().int().min(1).max(3),
    enabled: z.boolean(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Parámetros inválidos.');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'Sin permisos.');
  }
  try {
    const patch =
      parsed.data.periodNumber === 1
        ? { autoEvalEnabledP1: parsed.data.enabled }
        : parsed.data.periodNumber === 2
          ? { autoEvalEnabledP2: parsed.data.enabled }
          : { autoEvalEnabledP3: parsed.data.enabled };
    const [updated] = await db
      .update(teacherAssignments)
      .set({ ...patch, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(eq(teacherAssignments.id, parsed.data.assignmentId))
      .returning();
    await logAudit({
      entityType: 'AUTOEVAL_WINDOW',
      entityId: parsed.data.assignmentId,
      action: parsed.data.enabled ? 'HABILITAR_AUTOEVAL' : 'CERRAR_AUTOEVAL',
      newValue: `Periodo ${parsed.data.periodNumber}: ${parsed.data.enabled ? 'Habilitada' : 'Cerrada'}`,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo cambiar el estado de autoevaluación.', err);
  }
});

apiRouter.get('/autoeval/student-view', requireAuth, async (req: AuthRequest, res) => {
  const assignmentId = Number(req.query.assignmentId || 0);
  const periodId = Number(req.query.periodId || 0);
  if (!assignmentId || !periodId) return sendError(res, 400, 'assignmentId y periodId requeridos.');
  try {
    const studentId = req.appUser!.id;
    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, assignmentId)).limit(1);
    const [period] = await db.select().from(periods).where(eq(periods.id, periodId)).limit(1);
    if (!asg || !period) return sendError(res, 404, 'Asignación o periodo no encontrado.');

    const model = await resolveGradingModelForCourse(asg.courseId);
    const rubrics = await db.select().from(autoEvalRubrics).where(and(eq(autoEvalRubrics.assignmentId, assignmentId), eq(autoEvalRubrics.active, true)));
    const events = await db
      .select({
        id: heteroEvents.id,
        eventDate: heteroEvents.eventDate,
        classTopic: heteroEvents.classTopic,
        discountApplied: heteroEvents.discountApplied,
        justification: heteroEvents.justification,
        causeName: heteroCauses.name,
      })
      .from(heteroEvents)
      .leftJoin(heteroCauses, eq(heteroEvents.causeId, heteroCauses.id))
      .where(
        and(
          eq(heteroEvents.assignmentId, assignmentId),
          eq(heteroEvents.periodId, periodId),
          eq(heteroEvents.studentUserId, studentId),
          eq(heteroEvents.active, true)
        )
      )
      .orderBy(desc(heteroEvents.eventDate));

    const heteroCalc = computeHeteroScore(events.map((e) => e.discountApplied), model);
    const [submission] = await db
      .select()
      .from(autoEvalSubmissions)
      .where(
        and(
          eq(autoEvalSubmissions.assignmentId, assignmentId),
          eq(autoEvalSubmissions.periodId, periodId),
          eq(autoEvalSubmissions.studentUserId, studentId)
        )
      )
      .limit(1);

    const enabled =
      period.periodNumber === 1
        ? asg.autoEvalEnabledP1
        : period.periodNumber === 2
          ? asg.autoEvalEnabledP2
          : asg.autoEvalEnabledP3;

    res.json({
      enabled,
      alreadySubmitted: Boolean(submission),
      submission: submission ?? null,
      model,
      rubrics,
      heteroEvents: events,
      currentHetero: heteroCalc.value,
    });
  } catch (err) {
    sendError(res, 500, 'Error cargando autoevaluación.', err);
  }
});

apiRouter.post('/autoeval/submit', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    periodId: z.number().int().positive(),
    studentReflection: z.string().optional().default(''),
    responses: z.array(z.object({ rubricId: z.number().int().positive(), score: z.number().min(1).max(5) })).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Respuestas de autoevaluación inválidas.');
  try {
    const studentId = req.appUser!.id;
    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, parsed.data.assignmentId)).limit(1);
    const [period] = await db.select().from(periods).where(eq(periods.id, parsed.data.periodId)).limit(1);
    if (!asg || !period) return sendError(res, 404, 'Asignación o periodo no encontrado.');

    const enabled =
      period.periodNumber === 1
        ? asg.autoEvalEnabledP1
        : period.periodNumber === 2
          ? asg.autoEvalEnabledP2
          : asg.autoEvalEnabledP3;
    if (!enabled) {
      return sendError(res, 403, 'El docente aún no ha habilitado la autoevaluación para este periodo.');
    }

    const existing = await db
      .select()
      .from(autoEvalSubmissions)
      .where(
        and(
          eq(autoEvalSubmissions.assignmentId, asg.id),
          eq(autoEvalSubmissions.periodId, period.id),
          eq(autoEvalSubmissions.studentUserId, studentId)
        )
      )
      .limit(1);
    if (existing.length > 0) {
      return sendError(res, 409, 'Ya enviaste tu autoevaluación en este periodo (solo se permite una vez por periodo).');
    }

    const model = await resolveGradingModelForCourse(asg.courseId);
    const rubrics = await db.select().from(autoEvalRubrics).where(and(eq(autoEvalRubrics.assignmentId, asg.id), eq(autoEvalRubrics.active, true)));
    let wSum = 0;
    let wTot = 0;
    for (const r of parsed.data.responses) {
      const rub = rubrics.find((x) => x.id === r.rubricId);
      const w = rub?.weightPercent ?? 1;
      wSum += r.score * w;
      wTot += w;
    }
    const rawAverage = wTot > 0 ? Math.round((wSum / wTot) * 100) / 100 : 1.0;

    const events = await db
      .select()
      .from(heteroEvents)
      .where(
        and(
          eq(heteroEvents.assignmentId, asg.id),
          eq(heteroEvents.periodId, period.id),
          eq(heteroEvents.studentUserId, studentId),
          eq(heteroEvents.active, true)
        )
      );
    const heteroCalc = computeHeteroScore(events.map((e) => e.discountApplied), model);
    const adjustedScore = computeAdjustedAutoScore(rawAverage, heteroCalc.value, model);

    const [created] = await db
      .insert(autoEvalSubmissions)
      .values({
        assignmentId: asg.id,
        periodId: period.id,
        studentUserId: studentId,
        rawAverage,
        heteroAtSubmission: heteroCalc.value,
        adjustedScore,
        studentReflection: parsed.data.studentReflection,
      })
      .returning();

    await db.insert(autoEvalResponses).values(
      parsed.data.responses.map((r) => ({
        submissionId: created.id,
        rubricId: r.rubricId,
        score: r.score,
      }))
    );

    await logAudit({
      entityType: 'AUTOEVAL_SUBMISSION',
      entityId: created.id,
      studentUserId: studentId,
      courseId: asg.courseId,
      action: 'ENVIO_AUTOEVAL',
      newValue: `Bruta: ${rawAverage} · Hetero: ${heteroCalc.value} · Ajustada: ${adjustedScore}`,
      reason: parsed.data.studentReflection || 'Autoevaluación única del periodo',
      performedBy: studentId,
      performedByEmail: req.appUser!.email,
    });

    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo registrar la autoevaluación.', err);
  }
});

// ---------- SEMÁFORO AMBIENTAL ----------

apiRouter.get('/environmental', requireAuth, async (req: AuthRequest, res) => {
  const assignmentId = Number(req.query.assignmentId || 0);
  const periodId = Number(req.query.periodId || 0);
  try {
    const conditions = [];
    if (assignmentId) conditions.push(eq(environmentalLogs.assignmentId, assignmentId));
    if (periodId) conditions.push(eq(environmentalLogs.periodId, periodId));
    const [criteria, logs] = await Promise.all([
      db.select().from(environmentalCriteria).where(eq(environmentalCriteria.active, true)),
      db
        .select({
          id: environmentalLogs.id,
          assignmentId: environmentalLogs.assignmentId,
          courseId: environmentalLogs.courseId,
          courseCode: courses.code,
          periodId: environmentalLogs.periodId,
          criterionId: environmentalLogs.criterionId,
          criterionName: environmentalCriteria.name,
          logDate: environmentalLogs.logDate,
          classTopic: environmentalLogs.classTopic,
          status: environmentalLogs.status,
          coevalImpact: environmentalLogs.coevalImpact,
          observations: environmentalLogs.observations,
          createdBy: environmentalLogs.createdBy,
        })
        .from(environmentalLogs)
        .innerJoin(environmentalCriteria, eq(environmentalLogs.criterionId, environmentalCriteria.id))
        .innerJoin(courses, eq(environmentalLogs.courseId, courses.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(environmentalLogs.logDate), desc(environmentalLogs.id)),
    ]);
    res.json({ criteria, logs });
  } catch (err) {
    sendError(res, 500, 'Error consultando semáforo ambiental.', err);
  }
});

apiRouter.post('/environmental/criteria', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    institutionId: z.number().int().positive(),
    name: z.string().min(3),
    description: z.string().optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de criterio inválidos.');
  try {
    const [created] = await db.insert(environmentalCriteria).values({ ...parsed.data, updatedBy: req.appUser!.email }).returning();
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo crear el criterio ambiental.', err);
  }
});

apiRouter.post('/environmental/logs', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const schema = z.object({
    assignmentId: z.number().int().positive(),
    periodId: z.number().int().positive(),
    criterionId: z.number().int().positive(),
    logDate: z.string().min(8),
    classTopic: z.string().optional().default(''),
    status: z.enum(['VERDE', 'AMARILLO', 'ROJO']),
    observations: z.string().optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de semáforo inválidos.');
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'Sin permisos sobre esta asignación.');
  }
  try {
    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, parsed.data.assignmentId)).limit(1);
    if (!asg) return sendError(res, 404, 'Asignación no encontrada.');
    const model = await resolveGradingModelForCourse(asg.courseId);
    const impact = trafficImpactFromStatus(parsed.data.status, model);

    const [created] = await db
      .insert(environmentalLogs)
      .values({
        ...parsed.data,
        courseId: asg.courseId,
        coevalImpact: impact,
        createdBy: req.appUser!.email,
      })
      .returning();

    await logAudit({
      entityType: 'ENVIRONMENTAL_LOG',
      entityId: created.id,
      courseId: asg.courseId,
      action: `SEMAFORO_${created.status}`,
      newValue: `Impacto coevaluación: ${impact}`,
      reason: created.observations || created.classTopic,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, 500, 'No se pudo registrar el semáforo ambiental.', err);
  }
});

// Question bank, diagnostic tests & analytics routes are handled by ./routes-diagnostics.ts

// ---------- LIVE QUIZ (KAHOOT-STYLE POR CURSO Y MATERIA, NOTA 5.0 / N) ----------

// Returns ONLY bank questions matching the teacher's selected assignment (course grade + subject area).
apiRouter.get(
  '/quiz/bank-for-assignment/:assignmentId',
  requireAuth,
  requireRoles('RECTOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    const assignmentId = Number(req.params.assignmentId);
    if (!assignmentId) return sendError(res, 400, 'Asignación inválida.');
    if (!(await assertTeacherOwnsAssignment(req, assignmentId))) {
      return sendError(res, 403, 'No tienes permisos sobre esta asignación.');
    }
    try {
      const [asg] = await db
        .select({
          id: teacherAssignments.id,
          courseId: teacherAssignments.courseId,
          subjectId: teacherAssignments.subjectId,
          courseCode: courses.code,
          gradeCode: grades.code,
          subjectName: subjects.name,
          subjectArea: subjects.area,
        })
        .from(teacherAssignments)
        .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
        .innerJoin(grades, eq(courses.gradeId, grades.id))
        .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
        .where(eq(teacherAssignments.id, assignmentId))
        .limit(1);
      if (!asg) return sendError(res, 404, 'Asignación no encontrada.');

      const targetArea = mapToIcfesArea(asg.subjectArea);
      const bankRows = await db
        .select({
          id: questionBank.id,
          gradeCode: questionBank.gradeCode,
          area: questionBank.area,
          subjectId: questionBank.subjectId,
          subjectArea: subjects.area,
          competency: questionBank.competency,
          component: questionBank.component,
          dbaText: questionBank.dbaText,
          prompt: questionBank.prompt,
          optionA: questionBank.optionA,
          optionB: questionBank.optionB,
          optionC: questionBank.optionC,
          optionD: questionBank.optionD,
          correctOption: questionBank.correctOption,
          explanation: questionBank.explanation,
          imageDataUrl: questionBank.imageDataUrl,
          timeLimitSeconds: questionBank.timeLimitSeconds,
        })
        .from(questionBank)
        .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
        .where(and(eq(questionBank.active, true), eq(questionBank.gradeCode, asg.gradeCode)));

      const filtered = bankRows
        .filter((q) => q.subjectId === asg.subjectId || mapToIcfesArea(q.area || q.subjectArea) === targetArea)
        .map((q) => ({ ...q, area: mapToIcfesArea(q.area || q.subjectArea) }));

      res.json({
        assignment: {
          id: asg.id,
          courseCode: asg.courseCode,
          gradeCode: asg.gradeCode,
          subjectName: asg.subjectName,
          area: targetArea,
        },
        questions: filtered,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudieron consultar las preguntas del área.', err);
    }
  }
);

apiRouter.get('/quiz/sessions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const rows = await db
      .select({
        id: quizSessions.id,
        roomCode: quizSessions.roomCode,
        title: quizSessions.title,
        status: quizSessions.status,
        assignmentId: quizSessions.assignmentId,
        periodId: quizSessions.periodId,
        courseCode: courses.code,
        subjectName: subjects.name,
        subjectArea: subjects.area,
        maxScore: quizSessions.maxScore,
        pointsPerQuestion: quizSessions.pointsPerQuestion,
        questionIdsJson: quizSessions.questionIdsJson,
        questionsSnapshotJson: quizSessions.questionsSnapshotJson,
        pushedActivityId: quizSessions.pushedActivityId,
        createdAt: quizSessions.createdAt,
        teacherUserId: teacherAssignments.teacherUserId,
      })
      .from(quizSessions)
      .innerJoin(teacherAssignments, eq(quizSessions.assignmentId, teacherAssignments.id))
      .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
      .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
      .orderBy(desc(quizSessions.id))
      .limit(25);

    const visible =
      role === 'DOCENTE'
        ? rows.filter((r) => r.teacherUserId === user.id)
        : rows;

    res.json(
      visible.map((r) => {
        let totalQuestions = 0;
        try {
          const snap = JSON.parse(r.questionsSnapshotJson || '[]');
          totalQuestions = Array.isArray(snap) && snap.length > 0 ? snap.length : JSON.parse(r.questionIdsJson || '[]').length;
        } catch {
          totalQuestions = 0;
        }
        return {
          id: r.id,
          roomCode: r.roomCode,
          title: r.title,
          status: r.status,
          assignmentId: r.assignmentId,
          periodId: r.periodId,
          courseCode: r.courseCode,
          subjectName: r.subjectName,
          area: mapToIcfesArea(r.subjectArea),
          totalQuestions,
          maxScore: r.maxScore,
          pointsPerQuestion: r.pointsPerQuestion,
          pushedActivityId: r.pushedActivityId,
          createdAt: r.createdAt,
        };
      })
    );
  } catch (err) {
    sendError(res, 500, 'Error consultando salas de quiz.', err);
  }
});

apiRouter.post('/quiz/sessions', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const customQuestionSchema = z.object({
    prompt: z.string().trim().min(5),
    optionA: z.string().trim().min(1),
    optionB: z.string().trim().min(1),
    optionC: z.string().trim().min(1),
    optionD: z.string().trim().min(1),
    correctOption: z.enum(['A', 'B', 'C', 'D']),
    competency: z.string().trim().optional().default('Comprensión del tema'),
    component: z.string().trim().optional().default(''),
    explanation: z.string().trim().optional().default(''),
    imageDataUrl: z.string().optional().default(''),
    timeLimitSeconds: z.number().int().min(5).max(180).optional(),
    saveToBank: z.boolean().optional().default(false),
  });

  const schema = z.object({
    assignmentId: z.number().int().positive(),
    periodId: z.number().int().positive(),
    title: z.string().trim().min(3),
    defaultTimeLimitSeconds: z.number().int().min(5).max(180).optional().default(25),
    questionIds: z.array(z.number().int().positive()).optional().default([]),
    customQuestions: z.array(customQuestionSchema).optional().default([]),
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos de quiz inválidos.');
  }
  if (parsed.data.questionIds.length === 0 && parsed.data.customQuestions.length === 0) {
    return sendError(res, 400, 'Selecciona al menos una pregunta del área o agrega una pregunta desde cero.');
  }
  if (!(await assertTeacherOwnsAssignment(req, parsed.data.assignmentId))) {
    return sendError(res, 403, 'Sin permisos sobre esta asignación (curso y materia).');
  }

  try {
    const [asg] = await db
      .select({
        id: teacherAssignments.id,
        courseId: teacherAssignments.courseId,
        subjectId: teacherAssignments.subjectId,
        gradeCode: grades.code,
        subjectName: subjects.name,
        subjectArea: subjects.area,
      })
      .from(teacherAssignments)
      .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
      .innerJoin(grades, eq(courses.gradeId, grades.id))
      .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
      .where(eq(teacherAssignments.id, parsed.data.assignmentId))
      .limit(1);
    if (!asg) return sendError(res, 404, 'Asignación curso–materia no encontrada.');

    const targetArea = mapToIcfesArea(asg.subjectArea);
    const snapshotList: QuizQuestionSnapshot[] = [];
    const bankIdsUsed: number[] = [];

    if (parsed.data.questionIds.length > 0) {
      const bankRows = await db
        .select({
          id: questionBank.id,
          gradeCode: questionBank.gradeCode,
          area: questionBank.area,
          subjectId: questionBank.subjectId,
          subjectArea: subjects.area,
          competency: questionBank.competency,
          component: questionBank.component,
          dbaText: questionBank.dbaText,
          prompt: questionBank.prompt,
          optionA: questionBank.optionA,
          optionB: questionBank.optionB,
          optionC: questionBank.optionC,
          optionD: questionBank.optionD,
          correctOption: questionBank.correctOption,
          explanation: questionBank.explanation,
          imageDataUrl: questionBank.imageDataUrl,
        })
        .from(questionBank)
        .innerJoin(subjects, eq(questionBank.subjectId, subjects.id))
        .where(and(eq(questionBank.active, true), inArray(questionBank.id, parsed.data.questionIds)));

      for (const qId of parsed.data.questionIds) {
        const q = bankRows.find((x) => x.id === qId);
        if (!q) continue;
        // Enforce area & grade match on server!
        const qArea = mapToIcfesArea(q.area || q.subjectArea);
        if (q.gradeCode !== asg.gradeCode || (q.subjectId !== asg.subjectId && qArea !== targetArea)) {
          return sendError(
            res,
            400,
            'Todas las preguntas del banco deben pertenecer al grado y área de la materia asignada.'
          );
        }
        bankIdsUsed.push(q.id);
        snapshotList.push({
          index: snapshotList.length,
          bankQuestionId: q.id,
          source: 'BANK',
          area: qArea,
          competency: q.competency || 'Competencia del área',
          component: q.component || '',
          dbaText: q.dbaText || '',
          prompt: q.prompt,
          imageDataUrl: q.imageDataUrl || '',
          optionA: q.optionA,
          optionB: q.optionB,
          optionC: q.optionC,
          optionD: q.optionD,
          correctOption: q.correctOption as 'A' | 'B' | 'C' | 'D',
          explanation: q.explanation || '',
          timeLimitSeconds: parsed.data.defaultTimeLimitSeconds,
        });
      }
    }

    for (const cq of parsed.data.customQuestions) {
      if (cq.imageDataUrl && !isSafeImageDataUrl(cq.imageDataUrl)) {
        return sendError(res, 400, 'La imagen de una pregunta no es válida o supera el tamaño permitido (máx. 2 MB).');
      }
      let savedBankId: number | null = null;
      if (cq.saveToBank) {
        const [inserted] = await db
          .insert(questionBank)
          .values({
            subjectId: asg.subjectId,
            gradeCode: asg.gradeCode,
            area: targetArea,
            dbaText: '',
            competency: cq.competency || 'Comprensión del tema',
            component: cq.component || asg.subjectName,
            level: 'Medio',
            difficulty: 'MEDIO',
            evidence: `Pregunta creada en quiz de ${asg.subjectName}`,
            context: '',
            imageDataUrl: cq.imageDataUrl || '',
            prompt: cq.prompt,
            optionA: cq.optionA,
            optionB: cq.optionB,
            optionC: cq.optionC,
            optionD: cq.optionD,
            correctOption: cq.correctOption,
            explanation: cq.explanation || '',
            timeLimitSeconds: cq.timeLimitSeconds || parsed.data.defaultTimeLimitSeconds,
            updatedBy: req.appUser!.email,
          })
          .returning({ id: questionBank.id });
        savedBankId = inserted?.id ?? null;
        if (savedBankId) bankIdsUsed.push(savedBankId);
      }
      snapshotList.push({
        index: snapshotList.length,
        bankQuestionId: savedBankId,
        source: 'CUSTOM',
        area: targetArea,
        competency: cq.competency || 'Comprensión del tema',
        component: cq.component || asg.subjectName,
        dbaText: '',
        prompt: cq.prompt,
        imageDataUrl: cq.imageDataUrl || '',
        optionA: cq.optionA,
        optionB: cq.optionB,
        optionC: cq.optionC,
        optionD: cq.optionD,
        correctOption: cq.correctOption,
        explanation: cq.explanation || '',
        timeLimitSeconds: cq.timeLimitSeconds || parsed.data.defaultTimeLimitSeconds,
      });
    }

    if (snapshotList.length === 0) {
      return sendError(res, 400, 'No se pudo construir ninguna pregunta válida para el quiz.');
    }

    const maxScore = 5.0;
    const pointsPerQuestion = computeQuizPointsPerQuestion(snapshotList.length, maxScore);
    const roomCode = generateRoomCode();
    const [created] = await db
      .insert(quizSessions)
      .values({
        roomCode,
        assignmentId: parsed.data.assignmentId,
        periodId: parsed.data.periodId,
        title: parsed.data.title,
        hostUserId: req.appUser!.id,
        status: 'LOBBY',
        currentQuestionIndex: -1,
        questionIdsJson: JSON.stringify(bankIdsUsed),
        questionsSnapshotJson: JSON.stringify(snapshotList),
        defaultTimeLimitSeconds: parsed.data.defaultTimeLimitSeconds,
        maxScore,
        pointsPerQuestion,
      })
      .returning();

    res.status(201).json({
      ...created,
      totalQuestions: snapshotList.length,
      maxScore,
      pointsPerQuestion,
    });
  } catch (err) {
    sendError(res, 500, 'No se pudo crear la sala de quiz.', err);
  }
});

apiRouter.get('/quiz/sessions/:roomCode', requireAuth, async (req: AuthRequest, res) => {
  try {
    const snapshot = await buildRoomSnapshot(String(req.params.roomCode));
    if (!snapshot) return sendError(res, 404, 'Sala no encontrada.');
    res.json(snapshot);
  } catch (err) {
    sendError(res, 500, 'Error consultando la sala.', err);
  }
});

// Feedback & Improvement Plan Report for a finished quiz (student gets own, teacher/rector gets full group diagnosis).
apiRouter.get('/quiz/sessions/:roomCode/report', requireAuth, async (req: AuthRequest, res) => {
  try {
    const code = String(req.params.roomCode).toUpperCase().trim();
    const role = normalizeRole(req.appUser!.role);
    const isStaff = role === 'RECTOR' || role === 'COORDINADOR' || role === 'DOCENTE';
    if (role === 'DOCENTE') {
      const [session] = await db
        .select({ assignmentId: quizSessions.assignmentId })
        .from(quizSessions)
        .where(eq(quizSessions.roomCode, code))
        .limit(1);
      if (!session) return sendError(res, 404, 'Informe de quiz no encontrado.');
      if (!(await assertTeacherOwnsAssignment(req, session.assignmentId))) {
        return sendError(res, 403, 'Solo puedes consultar informes de tus propias salas de quiz.');
      }
    }
    const report = await buildQuizSessionReport(code, req.appUser!.id, isStaff);
    if (!report) return sendError(res, 404, 'Informe de quiz no encontrado.');
    res.json(report);
  } catch (err) {
    sendError(res, 500, 'No se pudo generar el informe del quiz.', err);
  }
});

apiRouter.post('/quiz/sessions/:roomCode/join', requireAuth, async (req: AuthRequest, res) => {
  const code = String(req.params.roomCode).toUpperCase().trim();
  const displayName = String(req.body?.displayName ?? req.appUser!.fullName).trim().slice(0, 40);
  try {
    const [session] = await db.select().from(quizSessions).where(eq(quizSessions.roomCode, code)).limit(1);
    if (!session) return sendError(res, 404, 'Código de sala inválido.');

    const [participant] = await db
      .insert(quizParticipants)
      .values({
        sessionId: session.id,
        studentUserId: req.appUser!.id,
        displayName,
      })
      .onConflictDoUpdate({
        target: [quizParticipants.sessionId, quizParticipants.studentUserId],
        set: { displayName },
      })
      .returning();

    broadcastRoomUpdate(code);
    res.json({ participant, snapshot: await buildRoomSnapshot(code) });
  } catch (err) {
    sendError(res, 500, 'No se pudo unir a la sala.', err);
  }
});

apiRouter.post('/quiz/sessions/:roomCode/control', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const code = String(req.params.roomCode).toUpperCase().trim();
  const action = String(req.body?.action ?? '');
  try {
    const [session] = await db.select().from(quizSessions).where(eq(quizSessions.roomCode, code)).limit(1);
    if (!session) return sendError(res, 404, 'Sala no encontrada.');
    if (!(await assertTeacherOwnsAssignment(req, session.assignmentId))) {
      return sendError(res, 403, 'No tienes permisos para controlar esta sala.');
    }
    const snapList = JSON.parse(session.questionsSnapshotJson || '[]');
    const legacyIds = JSON.parse(session.questionIdsJson || '[]');
    const totalCount = Array.isArray(snapList) && snapList.length > 0 ? snapList.length : legacyIds.length;

    if (action === 'start') {
      await db.update(quizSessions).set({ status: 'QUESTION', currentQuestionIndex: 0, questionStartedAt: new Date() }).where(eq(quizSessions.id, session.id));
    } else if (action === 'reveal') {
      await db.update(quizSessions).set({ status: 'REVEAL' }).where(eq(quizSessions.id, session.id));
    } else if (action === 'next') {
      const nextIdx = session.currentQuestionIndex + 1;
      if (nextIdx >= totalCount) {
        await db.update(quizSessions).set({ status: 'FINISHED', finishedAt: new Date() }).where(eq(quizSessions.id, session.id));
      } else {
        await db.update(quizSessions).set({ status: 'QUESTION', currentQuestionIndex: nextIdx, questionStartedAt: new Date() }).where(eq(quizSessions.id, session.id));
      }
    } else if (action === 'finish') {
      await db.update(quizSessions).set({ status: 'FINISHED', finishedAt: new Date() }).where(eq(quizSessions.id, session.id));
    } else {
      return sendError(res, 400, 'Acción de control inválida.');
    }

    const snapshot = await buildRoomSnapshot(code);
    broadcastRoomUpdate(code);
    res.json(snapshot);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar el estado del quiz.', err);
  }
});

apiRouter.post('/quiz/sessions/:roomCode/push-procedural', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const code = String(req.params.roomCode).toUpperCase().trim();
  const weightPercent = Number(req.body?.weightPercent ?? 15);
  try {
    const [session] = await db.select().from(quizSessions).where(eq(quizSessions.roomCode, code)).limit(1);
    if (!session) return sendError(res, 404, 'Sala no encontrada.');
    if (!(await assertTeacherOwnsAssignment(req, session.assignmentId))) {
      return sendError(res, 403, 'Sin permisos sobre esta sala.');
    }
    if (session.pushedActivityId) {
      return sendError(res, 409, 'Este quiz ya fue transferido a la planilla procedimental.');
    }
    const snapList = JSON.parse(session.questionsSnapshotJson || '[]');
    const legacyIds = JSON.parse(session.questionIdsJson || '[]');
    const totalQ = Math.max(1, Array.isArray(snapList) && snapList.length > 0 ? snapList.length : legacyIds.length);
    const maxScore = session.maxScore || 5.0;
    const pointsPerQ = computeQuizPointsPerQuestion(totalQ, maxScore);
    const [asg] = await db.select().from(teacherAssignments).where(eq(teacherAssignments.id, session.assignmentId)).limit(1);

    const [activity] = await db
      .insert(proceduralActivities)
      .values({
        assignmentId: session.assignmentId,
        periodId: session.periodId,
        name: `Quiz en vivo: ${session.title} (${session.roomCode})`,
        activityType: 'QUIZ',
        dueDate: new Date().toISOString().slice(0, 10),
        weightPercent,
        observations: `Calificación exacta 5.0 / ${totalQ} preguntas (${pointsPerQ.toFixed(2)} pts c/u). Sala ${session.roomCode}.`,
        sourceQuizSessionId: session.id,
        updatedBy: req.appUser!.email,
      })
      .returning();

    const participants = await db.select().from(quizParticipants).where(eq(quizParticipants.sessionId, session.id));
    for (const p of participants) {
      if (!p.studentUserId) continue;
      // Exact grade: max 5.0 divided equally by question count
      const exactGrade = computeQuizGrade(p.correctCount, totalQ, maxScore);
      const bounded = Math.max(1.0, Math.min(5.0, Math.round(exactGrade * 10) / 10));
      await db
        .insert(proceduralScores)
        .values({
          activityId: activity.id,
          studentUserId: p.studentUserId,
          score: bounded,
          observations: `Aciertos: ${p.correctCount}/${totalQ} · Nota quiz: ${exactGrade.toFixed(2)} / 5.0`,
          updatedBy: req.appUser!.email,
        })
        .onConflictDoNothing();
    }

    await rebalanceProceduralWeights(session.assignmentId, session.periodId);
    await db.update(quizSessions).set({ pushedActivityId: activity.id }).where(eq(quizSessions.id, session.id));
    await logAudit({
      entityType: 'QUIZ_TO_PROCEDURAL',
      entityId: session.id,
      courseId: asg?.courseId ?? null,
      action: 'EXPORTAR_QUIZ_PLANILLA',
      newValue: `Actividad ID ${activity.id} (${participants.length} participantes, escala 5.0/${totalQ})`,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    broadcastRoomUpdate(code);
    res.json({ activity, pushedCount: participants.length });
  } catch (err) {
    sendError(res, 500, 'No se pudo transferir el quiz a procedimental.', err);
  }
});

// ---------- TRASLADOS Y PROMOCIÓN ----------

apiRouter.get('/transfers', requireAuth, requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const [rows, allCourses, teachingAsg] = await Promise.all([
      db
        .select({
          id: transfers.id,
          studentUserId: transfers.studentUserId,
          studentName: users.fullName,
          transferType: transfers.transferType,
          fromCourseId: transfers.fromCourseId,
          toCourseId: transfers.toCourseId,
          academicYear: transfers.academicYear,
          reason: transfers.reason,
          snapshotJson: transfers.snapshotJson,
          createdAt: transfers.createdAt,
        })
        .from(transfers)
        .innerJoin(users, eq(transfers.studentUserId, users.id))
        .orderBy(desc(transfers.createdAt))
        .limit(80),
      db.select().from(courses),
      role === 'DOCENTE'
        ? db.select({ courseId: teacherAssignments.courseId }).from(teacherAssignments).where(and(eq(teacherAssignments.teacherUserId, user.id), eq(teacherAssignments.active, true)))
        : Promise.resolve([]),
    ]);
    const courseById = new Map(allCourses.map((c) => [c.id, c]));
    const allowedTeacherCourses = new Set(teachingAsg.map((a) => a.courseId));
    if (user.assignedCourseId) allowedTeacherCourses.add(user.assignedCourseId);

    const scopedRows = rows.filter((r) => {
      if (role === 'RECTOR') return true;
      const fromC = courseById.get(r.fromCourseId);
      const toC = courseById.get(r.toCourseId);
      if (role === 'COORDINADOR') {
        return (
          (fromC && canCoordinatorAccessCampusShift(user, fromC.campusId, fromC.shift)) ||
          (toC && canCoordinatorAccessCampusShift(user, toC.campusId, toC.shift))
        );
      }
      return allowedTeacherCourses.has(r.fromCourseId) || allowedTeacherCourses.has(r.toCourseId);
    });

    res.json(
      scopedRows.slice(0, 50).map((r) => ({
        ...r,
        fromCourseCode: courseById.get(r.fromCourseId)?.code ?? String(r.fromCourseId),
        toCourseCode: courseById.get(r.toCourseId)?.code ?? String(r.toCourseId),
        snapshot: JSON.parse(r.snapshotJson || '{}'),
      }))
    );
  } catch (err) {
    sendError(res, 500, 'Error consultando traslados.', err);
  }
});

async function buildTransferPreview(studentUserId: number, toCourseId: number) {
  const [activeEnr] = await db
    .select()
    .from(enrollments)
    .where(and(eq(enrollments.studentUserId, studentUserId), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
    .limit(1);
  if (!activeEnr) {
    throw new Error('El estudiante no tiene una matrícula activa.');
  }

  const allPeriods = await db.select().from(periods).where(eq(periods.active, true));
  const fromAssignments = await db.select().from(teacherAssignments).where(and(eq(teacherAssignments.courseId, activeEnr.courseId), eq(teacherAssignments.active, true)));
  const toAssignments = await db.select().from(teacherAssignments).where(and(eq(teacherAssignments.courseId, toCourseId), eq(teacherAssignments.active, true)));
  const allSubjects = await db.select().from(subjects);

  const items = [];
  for (const period of allPeriods) {
    for (const fromAsg of fromAssignments) {
      const gb = await computeAssignmentGradebook(fromAsg.id, period.id);
      const stuRow = gb?.rows.find((r) => r.studentId === studentUserId);
      if (!stuRow || stuRow.procedural === null) continue;
      const toAsg = toAssignments.find((a) => a.subjectId === fromAsg.subjectId);
      const subj = allSubjects.find((s) => s.id === fromAsg.subjectId);
      items.push({
        periodId: period.id,
        periodName: period.name,
        subjectId: fromAsg.subjectId,
        subjectName: subj?.name ?? 'Materia',
        originProcedural: stuRow.procedural,
        originHetero: stuRow.hetero,
        originCoeval: stuRow.coeval,
        originFinal: stuRow.finalGrade,
        originConcepts: Object.entries(stuRow.activityScores).map(([actId, v]) => {
          const act = gb?.activities.find((a) => a.id === Number(actId));
          return { activity: act?.name ?? `Actividad ${actId}`, score: v.score };
        }),
        destinationAssignmentId: toAsg?.id ?? null,
        recalculatedNote: stuRow.procedural,
      });
    }
  }

  return {
    fromCourseId: activeEnr.courseId,
    toCourseId,
    enrollmentId: activeEnr.id,
    items,
  };
}

apiRouter.post('/transfers/preview', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const studentUserId = Number(req.body?.studentUserId || 0);
  const toCourseId = Number(req.body?.toCourseId || 0);
  if (!studentUserId || !toCourseId) return sendError(res, 400, 'Selecciona estudiante y curso destino.');
  try {
    const preview = await buildTransferPreview(studentUserId, toCourseId);
    if (!isRector(req.appUser!)) {
      const [fromCourse] = await db.select().from(courses).where(eq(courses.id, preview.fromCourseId)).limit(1);
      const [toCourse] = await db.select().from(courses).where(eq(courses.id, preview.toCourseId)).limit(1);
      if (
        !fromCourse ||
        !toCourse ||
        !canCoordinatorAccessCampusShift(req.appUser!, fromCourse.campusId, fromCourse.shift) ||
        !canCoordinatorAccessCampusShift(req.appUser!, toCourse.campusId, toCourse.shift)
      ) {
        return sendError(res, 403, 'El Coordinador solo puede trasladar estudiantes dentro de sus sedes y jornadas asignadas.');
      }
      if (fromCourse.shift.toLowerCase() !== toCourse.shift.toLowerCase()) {
        return sendError(res, 403, 'Solo el Rector puede trasladar estudiantes entre jornadas.');
      }
    }
    res.json(preview);
  } catch (err) {
    sendError(res, 400, err instanceof Error ? err.message : 'No se pudo generar la vista previa.');
  }
});

apiRouter.post('/transfers', requireAuth, requireRoles('RECTOR', 'COORDINADOR'), async (req: AuthRequest, res) => {
  const schema = z.object({
    studentUserId: z.number().int().positive(),
    toCourseId: z.number().int().positive(),
    transferType: z.enum(['TRASLADO_CURSO', 'PROMOCION_GRADO']),
    reason: z.string().min(5),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'Datos de traslado incompletos (incluye motivo).');
  try {
    const preview = await buildTransferPreview(parsed.data.studentUserId, parsed.data.toCourseId);
    if (preview.fromCourseId === preview.toCourseId) {
      return sendError(res, 400, 'El curso destino debe ser diferente al curso actual.');
    }

    const [fromCourse] = await db.select().from(courses).where(eq(courses.id, preview.fromCourseId)).limit(1);
    const [toCourse] = await db.select().from(courses).where(eq(courses.id, preview.toCourseId)).limit(1);
    if (!toCourse) return sendError(res, 404, 'Curso destino no encontrado.');

    if (!isRector(req.appUser!)) {
      if (parsed.data.transferType !== 'TRASLADO_CURSO') {
        return sendError(res, 403, 'Solo el Rector puede promover estudiantes de grado.');
      }
      if (
        !fromCourse ||
        !canCoordinatorAccessCampusShift(req.appUser!, fromCourse.campusId, fromCourse.shift) ||
        !canCoordinatorAccessCampusShift(req.appUser!, toCourse.campusId, toCourse.shift)
      ) {
        return sendError(res, 403, 'El Coordinador solo puede trasladar estudiantes dentro de sus sedes y jornadas asignadas.');
      }
      if (fromCourse.shift.toLowerCase() !== toCourse.shift.toLowerCase()) {
        return sendError(res, 403, 'Solo el Rector puede trasladar estudiantes entre jornadas.');
      }
    }

    await db
      .update(enrollments)
      .set({
        status: parsed.data.transferType === 'PROMOCION_GRADO' ? 'PROMOVIDA' : 'TRASLADADA',
        updatedAt: new Date(),
        updatedBy: req.appUser!.email,
      })
      .where(eq(enrollments.id, preview.enrollmentId));

    await db.insert(enrollments).values({
      studentUserId: parsed.data.studentUserId,
      courseId: parsed.data.toCourseId,
      academicYear: 2026,
      status: 'ACTIVA',
      enrolledAt: new Date().toISOString().slice(0, 10),
      updatedBy: req.appUser!.email,
    });

    // Keep student's campusId & shift synced with new course
    await db
      .update(users)
      .set({ campusId: toCourse.campusId, shift: toCourse.shift, updatedAt: new Date(), updatedBy: req.appUser!.email })
      .where(eq(users.id, parsed.data.studentUserId));

    if (parsed.data.transferType === 'TRASLADO_CURSO') {
      for (const item of preview.items) {
        if (!item.destinationAssignmentId || item.recalculatedNote === null) continue;
        const destActs = await db
          .select()
          .from(proceduralActivities)
          .where(
            and(
              eq(proceduralActivities.assignmentId, item.destinationAssignmentId),
              eq(proceduralActivities.periodId, item.periodId),
              eq(proceduralActivities.active, true)
            )
          );
        if (destActs.length > 0) {
          for (const da of destActs) {
            await db
              .insert(proceduralScores)
              .values({
                activityId: da.id,
                studentUserId: parsed.data.studentUserId,
                score: item.recalculatedNote,
                observations: `Homologación por traslado desde curso origen (promedio equivalente).`,
                updatedBy: req.appUser!.email,
              })
              .onConflictDoNothing();
          }
        }
      }
    }

    const [transfer] = await db
      .insert(transfers)
      .values({
        studentUserId: parsed.data.studentUserId,
        transferType: parsed.data.transferType,
        fromCourseId: preview.fromCourseId,
        toCourseId: parsed.data.toCourseId,
        academicYear: 2026,
        reason: parsed.data.reason,
        snapshotJson: JSON.stringify(preview),
        performedBy: req.appUser!.id,
      })
      .returning();

    await logAudit({
      entityType: parsed.data.transferType,
      entityId: transfer.id,
      studentUserId: parsed.data.studentUserId,
      courseId: parsed.data.toCourseId,
      action: parsed.data.transferType,
      previousValue: `Curso ${fromCourse?.code ?? preview.fromCourseId} (${fromCourse?.shift ?? ''})`,
      newValue: `Curso ${toCourse.code} (${toCourse.shift})`,
      reason: parsed.data.reason,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });

    res.status(201).json({ transfer, preview });
  } catch (err) {
    sendError(res, 500, 'No se pudo completar el traslado.', err);
  }
});

// CSV templates, imports and question/user exports are handled by ./routes-diagnostics.ts

apiRouter.get('/csv/export/gradebook', requireAuth, requireRoles('RECTOR', 'DOCENTE'), async (req: AuthRequest, res) => {
  const assignmentId = Number(req.query.assignmentId || 0);
  const periodId = Number(req.query.periodId || 0);
  if (!assignmentId || !periodId) return sendError(res, 400, 'assignmentId y periodId requeridos.');
  try {
    const gb = await computeAssignmentGradebook(assignmentId, periodId);
    if (!gb) return sendError(res, 404, 'Planilla no encontrada.');
    const csv = toCsv(
      ['Documento', 'Estudiante', 'Correo', 'Procedimental', 'Heteroevaluacion', 'Coevaluacion', 'Autoevaluacion_Ajustada', 'Actitudinal', 'Definitiva', 'Desempeno_1290'],
      gb.rows.map((r) => [
        r.documentNumber,
        r.fullName,
        r.email,
        r.procedural ?? '',
        r.hetero,
        r.coeval ?? '',
        r.autoAdjusted ?? '',
        r.attitudinal ?? '',
        r.finalGrade ?? '',
        r.performanceLevel,
      ])
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="planilla_${gb.assignment.courseCode}_${gb.assignment.subjectCode}.csv"`);
    res.send('\uFEFF' + csv);
  } catch (err) {
    sendError(res, 500, 'No se pudo exportar la planilla.', err);
  }
});

// /csv/export/questions is handled by ./routes-diagnostics.ts

// ---------- STUDENT PORTAL & AUDIT LOGS ----------

apiRouter.get('/student/overview', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const requestedId = Number(req.query.studentId || 0);
    if (role === 'ESTUDIANTE' && requestedId && requestedId !== user.id) {
      return sendError(res, 403, 'Solo puedes consultar tus propios resultados.');
    }
    const targetStudentId = role === 'ESTUDIANTE' ? user.id : (requestedId || user.id);

    if (role !== 'ESTUDIANTE' && targetStudentId !== user.id && !isRector(user)) {
      const [targetUser] = await db.select().from(users).where(eq(users.id, targetStudentId)).limit(1);
      const [enr] = await db
        .select({
          courseId: enrollments.courseId,
          campusId: courses.campusId,
          shift: courses.shift,
        })
        .from(enrollments)
        .innerJoin(courses, eq(enrollments.courseId, courses.id))
        .where(and(eq(enrollments.studentUserId, targetStudentId), eq(enrollments.status, 'ACTIVA'), eq(enrollments.active, true)))
        .limit(1);

      if (role === 'COORDINADOR') {
        const allowed = enr
          ? canCoordinatorAccessCampusShift(user, enr.campusId, enr.shift)
          : targetUser
            ? canCoordinatorAccessCampusShift(user, targetUser.campusId, targetUser.shift)
            : false;
        if (!allowed) {
          return sendError(res, 403, 'Este estudiante pertenece a otra sede o jornada fuera de tu alcance.');
        }
      }
      if (role === 'DOCENTE') {
        if (enr) {
          const isDirected = user.assignedCourseId && enr.courseId === user.assignedCourseId;
          const [teachesCourse] = await db
            .select({ id: teacherAssignments.id })
            .from(teacherAssignments)
            .where(
              and(
                eq(teacherAssignments.teacherUserId, user.id),
                eq(teacherAssignments.courseId, enr.courseId),
                eq(teacherAssignments.active, true)
              )
            )
            .limit(1);
          if (!isDirected && !teachesCourse) {
            return sendError(res, 403, 'Este estudiante no pertenece a tu curso dirigido ni a tus cursos asignados.');
          }
        }
      }
    }

    const activeEnrollments = await db
      .select({ courseId: enrollments.courseId, courseCode: courses.code, courseName: courses.name })
      .from(enrollments)
      .innerJoin(courses, eq(enrollments.courseId, courses.id))
      .where(and(eq(enrollments.studentUserId, targetStudentId), eq(enrollments.status, 'ACTIVA')));

    const allPeriods = await db.select().from(periods).where(eq(periods.active, true)).orderBy(periods.periodNumber);
    const courseIds = activeEnrollments.map((e) => e.courseId);

    const assignments =
      courseIds.length > 0
        ? await db.select().from(teacherAssignments).where(and(inArray(teacherAssignments.courseId, courseIds), eq(teacherAssignments.active, true)))
        : [];

    const gradeCards = [];
    for (const asg of assignments) {
      for (const period of allPeriods) {
        const gb = await computeAssignmentGradebook(asg.id, period.id);
        const row = gb?.rows.find((r) => r.studentId === targetStudentId);
        if (gb && row) {
          gradeCards.push({
            assignmentId: asg.id,
            periodId: period.id,
            periodName: period.name,
            subjectName: gb.assignment.subjectName,
            courseCode: gb.assignment.courseCode,
            teacherName: gb.assignment.teacherName,
            autoEvalEnabled: gb.assignment.autoEvalEnabled,
            ...row,
          });
        }
      }
    }

    const myEvents = await db
      .select({
        id: heteroEvents.id,
        eventDate: heteroEvents.eventDate,
        classTopic: heteroEvents.classTopic,
        discountApplied: heteroEvents.discountApplied,
        justification: heteroEvents.justification,
        causeName: heteroCauses.name,
        periodId: heteroEvents.periodId,
      })
      .from(heteroEvents)
      .leftJoin(heteroCauses, eq(heteroEvents.causeId, heteroCauses.id))
      .where(and(eq(heteroEvents.studentUserId, targetStudentId), eq(heteroEvents.active, true)))
      .orderBy(desc(heteroEvents.eventDate));

    const myLogs = await getRecentAuditLogs(40, targetStudentId);
    const myDiagnostics = await db
      .select({
        id: diagnosticAttempts.id,
        subjectName: subjects.name,
        totalQuestions: diagnosticAttempts.totalQuestions,
        correctCount: diagnosticAttempts.correctCount,
        scoreScaled: diagnosticAttempts.scoreScaled,
        submittedAt: diagnosticAttempts.submittedAt,
      })
      .from(diagnosticAttempts)
      .innerJoin(subjects, eq(diagnosticAttempts.subjectId, subjects.id))
      .where(eq(diagnosticAttempts.studentUserId, targetStudentId))
      .orderBy(desc(diagnosticAttempts.submittedAt));

    res.json({
      enrollments: activeEnrollments,
      gradeCards,
      heteroEvents: myEvents,
      auditLogs: myLogs,
      diagnosticAttempts: myDiagnostics,
    });
  } catch (err) {
    sendError(res, 500, 'No se pudo cargar el portal del estudiante.', err);
  }
});

apiRouter.get(
  '/academic/courses/:courseId/consolidated-status',
  requireAuth,
  requireRoles('RECTOR', 'COORDINADOR', 'DOCENTE'),
  async (req: AuthRequest, res) => {
    try {
      const courseId = Number(req.params.courseId);
      const periodId = Number(req.query.periodId || 0);
      if (!courseId || !Number.isInteger(courseId)) {
        return sendError(res, 400, 'ID de curso inválido.');
      }

      const [course] = await db.select().from(courses).where(eq(courses.id, courseId)).limit(1);
      if (!course) {
        return sendError(res, 404, 'Curso no encontrado.');
      }

      const user = req.appUser!;
      const role = normalizeRole(user.role);
      if (role === 'COORDINADOR') {
        if (!canCoordinatorAccessCampusShift(user, course.campusId, course.shift)) {
          return sendError(res, 403, 'Solo puedes consultar el estado consolidado de cursos de tus sedes y jornadas asignadas.');
        }
      } else if (role === 'DOCENTE') {
        if (!user.assignedCourseId || user.assignedCourseId !== courseId) {
          return sendError(
            res,
            403,
            'Solo puedes consultar el estado consolidado de todas las áreas del curso del cual eres director.'
          );
        }
      }

      const report = await computeCourseConsolidatedReport(courseId, periodId);
      if (!report) {
        return sendError(res, 404, 'No se encontró información de periodo o curso para generar el consolidado.');
      }
      res.json(report);
    } catch (err) {
      sendError(res, 500, 'No se pudo generar el estado académico consolidado del curso.', err);
    }
  }
);

apiRouter.get('/audit-logs', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const limit = Math.min(200, Math.max(10, Number(req.query.limit || 100)));
    const requestedStudentId = Number(req.query.studentId || 0) || undefined;

    // ESTUDIANTE: solo ve eventos asociados directamente a su usuario (ignora parámetros URL)
    if (role === 'ESTUDIANTE') {
      const logs = await getRecentAuditLogs(limit, user.id);
      return res.json(logs);
    }

    if (role === 'RECTOR') {
      const logs = await getRecentAuditLogs(limit, requestedStudentId);
      return res.json(logs);
    }

    // Fetch a generous window and strictly filter server-side by role scope
    const rawLogs = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(Math.max(400, limit * 4));

    const blockedGlobalEntities = new Set(['DATABASE', 'COORDINATOR_ASSIGNMENT']);

    if (role === 'COORDINADOR') {
      const [allCourses, activeEnrs] = await Promise.all([
        db.select().from(courses),
        db.select({ studentUserId: enrollments.studentUserId, courseId: enrollments.courseId }).from(enrollments).where(eq(enrollments.active, true)),
      ]);
      const allowedCourseIds = new Set(
        allCourses
          .filter((c) => canCoordinatorAccessCampusShift(user, c.campusId, c.shift))
          .map((c) => c.id)
      );
      const allowedStudentIds = new Set(
        activeEnrs.filter((e) => allowedCourseIds.has(e.courseId)).map((e) => e.studentUserId)
      );
      const filtered = rawLogs.filter((l) => {
        if (blockedGlobalEntities.has(l.entityType)) return false;
        if (requestedStudentId && l.studentUserId !== requestedStudentId) return false;
        if (l.performedBy === user.id) return true;
        if (l.courseId && allowedCourseIds.has(l.courseId)) return true;
        if (l.studentUserId && allowedStudentIds.has(l.studentUserId)) return true;
        return false;
      });
      return res.json(filtered.slice(0, limit));
    }

    // DOCENTE: solo ve acciones propias o eventos de cursos donde dicta clase / dirige curso
    const myAsgs = await db
      .select({ courseId: teacherAssignments.courseId })
      .from(teacherAssignments)
      .where(and(eq(teacherAssignments.teacherUserId, user.id), eq(teacherAssignments.active, true)));
    const allowedCourseIds = new Set(myAsgs.map((a) => a.courseId));
    if (user.assignedCourseId) allowedCourseIds.add(user.assignedCourseId);

    const teacherBlockedEntities = new Set([
      ...blockedGlobalEntities,
      'CSV_IMPORT_COORDINATORS',
      'CSV_IMPORT_TEACHERS',
      'CSV_IMPORT_STUDENTS',
      'CSV_IMPORT_COURSES',
      'CSV_IMPORT_SUBJECTS',
      'USER',
      'PASSWORD_RESET',
      'CAMPUS',
      'SUBJECT',
      'COURSE',
      'GRADING_MODEL',
    ]);

    const filtered = rawLogs.filter((l) => {
      if (teacherBlockedEntities.has(l.entityType) && l.performedBy !== user.id) return false;
      if (requestedStudentId && l.studentUserId !== requestedStudentId) return false;
      if (l.performedBy === user.id) return true;
      if (l.courseId && allowedCourseIds.has(l.courseId)) return true;
      return false;
    });
    res.json(filtered.slice(0, limit));
  } catch (err) {
    sendError(res, 500, 'No se pudo consultar la bitácora.', err);
  }
});

// ---------- NOTIFICACIONES INSTITUCIONALES ----------

apiRouter.get('/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const role = normalizeRole(user.role);
    const received = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientUserId, user.id))
      .orderBy(desc(notifications.createdAt))
      .limit(120);

    const unreadCount = received.filter((n) => !n.isRead).length;

    let sent: Array<typeof notifications.$inferSelect & { recipientName: string }> = [];
    if (role === 'RECTOR') {
      const sentRows = await db
        .select({
          id: notifications.id,
          recipientUserId: notifications.recipientUserId,
          recipientRole: notifications.recipientRole,
          type: notifications.type,
          title: notifications.title,
          message: notifications.message,
          justification: notifications.justification,
          previousScore: notifications.previousScore,
          newScore: notifications.newScore,
          studentUserId: notifications.studentUserId,
          studentName: notifications.studentName,
          courseId: notifications.courseId,
          courseCode: notifications.courseCode,
          subjectId: notifications.subjectId,
          subjectName: notifications.subjectName,
          assignmentId: notifications.assignmentId,
          periodId: notifications.periodId,
          activityId: notifications.activityId,
          activityName: notifications.activityName,
          performedByUserId: notifications.performedByUserId,
          performedByName: notifications.performedByName,
          performedByEmail: notifications.performedByEmail,
          isRead: notifications.isRead,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
          recipientName: users.fullName,
        })
        .from(notifications)
        .innerJoin(users, eq(notifications.recipientUserId, users.id))
        .where(eq(notifications.performedByUserId, user.id))
        .orderBy(desc(notifications.createdAt))
        .limit(200);
      sent = sentRows;
    }

    res.json({ received, sent, unreadCount });
  } catch (err) {
    sendError(res, 500, 'No se pudieron consultar las notificaciones.', err);
  }
});

apiRouter.patch('/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  const notifId = Number(req.params.id);
  if (!notifId) return sendError(res, 400, 'ID de notificación inválido.');
  try {
    const user = req.appUser!;
    const [existing] = await db.select().from(notifications).where(eq(notifications.id, notifId)).limit(1);
    if (!existing) return sendError(res, 404, 'Notificación no encontrada.');
    if (existing.recipientUserId !== user.id) {
      return sendError(res, 403, 'Solo el destinatario puede marcar esta notificación como leída.');
    }
    const [updated] = await db
      .update(notifications)
      .set({ isRead: true, readAt: new Date() })
      .where(eq(notifications.id, notifId))
      .returning();
    res.json(updated);
  } catch (err) {
    sendError(res, 500, 'No se pudo actualizar la notificación.', err);
  }
});

apiRouter.post('/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    await db
      .update(notifications)
      .set({ isRead: true, readAt: new Date() })
      .where(and(eq(notifications.recipientUserId, user.id), eq(notifications.isRead, false)));
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudieron marcar las notificaciones como leídas.', err);
  }
});

// Keep quizAnswers imported referenced cleanly
void quizAnswers;
