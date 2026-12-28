import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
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
  diagnosticTests,
  enrollments,
  environmentalLogs,
  externalAverages,
  grades,
  gradingModels,
  heteroEvents,
  notifications,
  periods,
  proceduralActivities,
  proceduralScores,
  questionBank,
  subjects,
  teacherAssignments,
  users,
} from '../db/schema.ts';
import {
  classifyDecreto1290,
  computeAdjustedAutoScore,
  computeAttitudinalScore,
  computeCoevalScore,
  computeEqualWeights,
  computeFinalPeriodGrade,
  computeHeteroScore,
  computeProceduralScore,
  DEFAULT_GRADING_MODEL,
  type GradingModelConfig,
} from '../shared/grading.ts';
import { computeDescriptiveStats } from '../shared/stats.ts';

export async function resolveGradingModelForCourse(courseId: number): Promise<GradingModelConfig> {
  const [course] = await db.select().from(courses).where(eq(courses.id, courseId)).limit(1);
  if (course?.gradingModelId) {
    const [m] = await db.select().from(gradingModels).where(eq(gradingModels.id, course.gradingModelId)).limit(1);
    if (m) return m;
  }
  if (course?.gradeId) {
    const [g] = await db.select().from(grades).where(eq(grades.id, course.gradeId)).limit(1);
    if (g?.gradingModelId) {
      const [m] = await db.select().from(gradingModels).where(eq(gradingModels.id, g.gradingModelId)).limit(1);
      if (m) return m;
    }
  }
  const [def] = await db
    .select()
    .from(gradingModels)
    .where(and(eq(gradingModels.isDefault, true), eq(gradingModels.active, true)))
    .limit(1);
  return def ?? DEFAULT_GRADING_MODEL;
}

export interface StudentGradebookRow {
  studentId: number;
  fullName: string;
  email: string;
  documentNumber: string;
  procedural: number | null;
  proceduralGradedCount: number;
  hetero: number;
  heteroDiscount: number;
  heteroEventsCount: number;
  coeval: number | null;
  coevalBase: number | null;
  environmentalDelta: number;
  autoRaw: number | null;
  autoAdjusted: number | null;
  autoSubmitted: boolean;
  attitudinal: number | null;
  finalGrade: number | null;
  performanceLevel: string;
  activityScores: Record<number, { score: number; observations: string }>;
}

export async function computeAssignmentGradebook(assignmentId: number, periodId: number) {
  const [assignment] = await db
    .select({
      id: teacherAssignments.id,
      courseId: teacherAssignments.courseId,
      subjectId: teacherAssignments.subjectId,
      teacherUserId: teacherAssignments.teacherUserId,
      autoEvalEnabledP1: teacherAssignments.autoEvalEnabledP1,
      autoEvalEnabledP2: teacherAssignments.autoEvalEnabledP2,
      autoEvalEnabledP3: teacherAssignments.autoEvalEnabledP3,
      courseCode: courses.code,
      courseName: courses.name,
      campusId: courses.campusId,
      shift: courses.shift,
      gradeId: courses.gradeId,
      subjectName: subjects.name,
      subjectCode: subjects.code,
      teacherName: users.fullName,
    })
    .from(teacherAssignments)
    .innerJoin(courses, eq(teacherAssignments.courseId, courses.id))
    .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
    .innerJoin(users, eq(teacherAssignments.teacherUserId, users.id))
    .where(eq(teacherAssignments.id, assignmentId))
    .limit(1);

  if (!assignment) {
    return null;
  }

  const [period] = await db.select().from(periods).where(eq(periods.id, periodId)).limit(1);
  const model = await resolveGradingModelForCourse(assignment.courseId);

  const enrolledStudents = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      documentNumber: users.documentNumber,
    })
    .from(enrollments)
    .innerJoin(users, eq(enrollments.studentUserId, users.id))
    .where(
      and(
        eq(enrollments.courseId, assignment.courseId),
        eq(enrollments.status, 'ACTIVA'),
        eq(enrollments.active, true),
        eq(users.active, true)
      )
    )
    .orderBy(users.fullName);

  const activities = await db
    .select()
    .from(proceduralActivities)
    .where(
      and(
        eq(proceduralActivities.assignmentId, assignmentId),
        eq(proceduralActivities.periodId, periodId),
        eq(proceduralActivities.active, true)
      )
    )
    .orderBy(proceduralActivities.dueDate, proceduralActivities.id);

  const activityIds = activities.map((a) => a.id);
  const scoresRows =
    activityIds.length > 0
      ? await db
          .select()
          .from(proceduralScores)
          .where(inArray(proceduralScores.activityId, activityIds))
      : [];

  const hEvents = await db
    .select()
    .from(heteroEvents)
    .where(
      and(
        eq(heteroEvents.assignmentId, assignmentId),
        eq(heteroEvents.periodId, periodId),
        eq(heteroEvents.active, true)
      )
    );

  const indicators = await db
    .select()
    .from(coevalIndicators)
    .where(and(eq(coevalIndicators.assignmentId, assignmentId), eq(coevalIndicators.active, true)));

  const cRecords = await db
    .select()
    .from(coevalRecords)
    .where(and(eq(coevalRecords.assignmentId, assignmentId), eq(coevalRecords.periodId, periodId)));

  const envLogs = await db
    .select()
    .from(environmentalLogs)
    .where(
      and(
        eq(environmentalLogs.assignmentId, assignmentId),
        eq(environmentalLogs.periodId, periodId)
      )
    );

  const autoSubs = await db
    .select()
    .from(autoEvalSubmissions)
    .where(
      and(
        eq(autoEvalSubmissions.assignmentId, assignmentId),
        eq(autoEvalSubmissions.periodId, periodId)
      )
    );

  const rubrics = await db
    .select()
    .from(autoEvalRubrics)
    .where(and(eq(autoEvalRubrics.assignmentId, assignmentId), eq(autoEvalRubrics.active, true)));

  const envImpacts = envLogs.map((l) => l.coevalImpact);

  const equalWeights = computeEqualWeights(activities.length);
  const activitiesWithWeights = activities.map((act, idx) => ({
    ...act,
    weightPercent: equalWeights[idx] ?? act.weightPercent,
    scoresCount: scoresRows.filter((s) => s.activityId === act.id).length,
  }));

  const rows: StudentGradebookRow[] = enrolledStudents.map((stu) => {
    const stuScores: Record<number, { score: number; observations: string }> = {};
    const procItems = activitiesWithWeights.map((act) => {
      const found = scoresRows.find((s) => s.activityId === act.id && s.studentUserId === stu.id);
      if (found) {
        stuScores[act.id] = { score: found.score, observations: found.observations };
      }
      return { score: found ? found.score : null, weightPercent: act.weightPercent };
    });

    const procCalc = computeProceduralScore(procItems, model);
    const stuDiscounts = hEvents
      .filter((e) => e.studentUserId === stu.id)
      .map((e) => e.discountApplied);
    const heteroCalc = computeHeteroScore(stuDiscounts, model);

    const indScores = indicators.map((ind) => {
      const matched = cRecords.filter(
        (r) =>
          r.indicatorId === ind.id &&
          (r.studentUserId === null || r.studentUserId === stu.id)
      );
      return {
        indicatorId: ind.id,
        weightPercent: ind.weightPercent,
        scores: matched.map((m) => m.score),
      };
    });
    const coevalCalc = computeCoevalScore(indScores, envImpacts, model);

    const sub = autoSubs.find((s) => s.studentUserId === stu.id);
    const autoRaw = sub ? sub.rawAverage : null;
    const autoAdjusted = sub ? computeAdjustedAutoScore(sub.rawAverage, heteroCalc.value, model) : null;

    const attitudinal = computeAttitudinalScore(
      {
        autoAdjusted,
        hetero: heteroCalc.value,
        coeval: coevalCalc.value,
      },
      model
    );

    const finalGrade = computeFinalPeriodGrade(procCalc.value, attitudinal, model);
    const performanceLevel = classifyDecreto1290(finalGrade, model.passThreshold);

    return {
      studentId: stu.id,
      fullName: stu.fullName,
      email: stu.email,
      documentNumber: stu.documentNumber,
      procedural: procCalc.value,
      proceduralGradedCount: procCalc.gradedCount,
      hetero: heteroCalc.value,
      heteroDiscount: heteroCalc.totalDiscount,
      heteroEventsCount: heteroCalc.eventsCount,
      coeval: coevalCalc.value,
      coevalBase: coevalCalc.baseValue,
      environmentalDelta: coevalCalc.environmentalDelta,
      autoRaw,
      autoAdjusted,
      autoSubmitted: Boolean(sub),
      attitudinal,
      finalGrade,
      performanceLevel,
      activityScores: stuScores,
    };
  });

  const autoEvalEnabled =
    period?.periodNumber === 1
      ? assignment.autoEvalEnabledP1
      : period?.periodNumber === 2
        ? assignment.autoEvalEnabledP2
        : assignment.autoEvalEnabledP3;

  const validFinals = rows.map((r) => r.finalGrade).filter((g): g is number => g !== null);
  const courseAverage =
    validFinals.length > 0
      ? Math.round((validFinals.reduce((a, b) => a + b, 0) / validFinals.length) * 100) / 100
      : null;

  const notificationRecipients = await findCourseNotificationRecipients(
    assignment.courseId,
    assignment.teacherUserId
  );

  return {
    assignment: { ...assignment, autoEvalEnabled },
    period,
    model,
    activities: activitiesWithWeights,
    indicators,
    rubrics,
    rows,
    notificationRecipients,
    summary: {
      studentCount: rows.length,
      courseAverage,
      passingCount: validFinals.filter((g) => g >= model.passThreshold).length,
      atRiskCount: validFinals.filter((g) => g < model.passThreshold).length,
    },
  };
}

export interface CourseConsolidatedSubject {
  assignmentId: number;
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  area: string;
  teacherName: string;
  average: number | null;
  passingCount: number;
  failingCount: number;
  gradedCount: number;
}

export interface CourseConsolidatedStudent {
  studentId: number;
  fullName: string;
  documentNumber: string;
  email: string;
  gradesByAssignment: Record<
    number,
    {
      finalGrade: number | null;
      procedural: number | null;
      attitudinal: number | null;
      performanceLevel: string;
      isPassing: boolean | null;
    }
  >;
  overallAverage: number | null;
  subjectsGraded: number;
  subjectsPassed: number;
  subjectsFailed: number;
  overallLevel: string;
  status: 'APROBADO' | 'EN_RIESGO' | 'REPROBADO' | 'PENDIENTE';
}

export interface CourseConsolidatedReport {
  course: {
    id: number;
    code: string;
    name: string;
    shift: string;
    academicYear: number;
    campusId: number;
    campusName: string;
    gradeId: number;
    gradeCode: string;
    directorName: string | null;
    directorDocument: string | null;
  };
  period: {
    id: number;
    name: string;
    periodNumber: number;
    academicYear: number;
  };
  model: {
    name: string;
    scaleMin: number;
    scaleMax: number;
    passThreshold: number;
    proceduralWeightPercent: number;
    attitudinalWeightPercent: number;
  };
  subjects: CourseConsolidatedSubject[];
  students: CourseConsolidatedStudent[];
  summary: {
    totalStudents: number;
    courseAverage: number | null;
    approvedCount: number;
    atRiskCount: number;
    failedCount: number;
    pendingCount: number;
    approvalRate: number;
    bestStudent: { fullName: string; average: number } | null;
    lowestSubject: { subjectName: string; area: string; average: number } | null;
  };
}

export async function computeCourseConsolidatedReport(
  courseId: number,
  periodId: number
): Promise<CourseConsolidatedReport | null> {
  const [courseRow] = await db
    .select({
      id: courses.id,
      code: courses.code,
      name: courses.name,
      shift: courses.shift,
      academicYear: courses.academicYear,
      campusId: courses.campusId,
      campusName: campuses.name,
      gradeId: courses.gradeId,
      gradeCode: grades.code,
    })
    .from(courses)
    .innerJoin(campuses, eq(courses.campusId, campuses.id))
    .innerJoin(grades, eq(courses.gradeId, grades.id))
    .where(eq(courses.id, courseId))
    .limit(1);

  if (!courseRow) return null;

  const [period] = periodId
    ? await db.select().from(periods).where(eq(periods.id, periodId)).limit(1)
    : await db.select().from(periods).where(eq(periods.active, true)).orderBy(periods.periodNumber).limit(1);

  if (!period) return null;

  const [model, directorRows, enrolledStudents, assignmentRows] = await Promise.all([
    resolveGradingModelForCourse(courseId),
    db
      .select({
        fullName: users.fullName,
        documentNumber: users.documentNumber,
      })
      .from(users)
      .where(
        and(
          eq(users.role, 'DOCENTE'),
          eq(users.assignedCourseId, courseId),
          eq(users.active, true)
        )
      )
      .limit(1),
    db
      .select({
        id: users.id,
        fullName: users.fullName,
        documentNumber: users.documentNumber,
        email: users.email,
      })
      .from(enrollments)
      .innerJoin(users, eq(enrollments.studentUserId, users.id))
      .where(
        and(
          eq(enrollments.courseId, courseId),
          eq(enrollments.status, 'ACTIVA'),
          eq(enrollments.active, true),
          eq(users.active, true)
        )
      )
      .orderBy(users.fullName),
    db
      .select({
        id: teacherAssignments.id,
        subjectId: subjects.id,
        subjectCode: subjects.code,
        subjectName: subjects.name,
        area: subjects.area,
        teacherName: users.fullName,
      })
      .from(teacherAssignments)
      .innerJoin(subjects, eq(teacherAssignments.subjectId, subjects.id))
      .innerJoin(users, eq(teacherAssignments.teacherUserId, users.id))
      .where(
        and(
          eq(teacherAssignments.courseId, courseId),
          eq(teacherAssignments.active, true),
          eq(subjects.active, true)
        )
      )
      .orderBy(subjects.area, subjects.name),
  ]);

  const gradebooks = await Promise.all(
    assignmentRows.map((a) => computeAssignmentGradebook(a.id, period.id))
  );

  const consolidatedSubjects: CourseConsolidatedSubject[] = [];
  const rowMaps = new Map<number, Map<number, StudentGradebookRow>>();

  for (let i = 0; i < assignmentRows.length; i += 1) {
    const asg = assignmentRows[i];
    const gb = gradebooks[i];
    const byStudent = new Map<number, StudentGradebookRow>();
    if (gb) {
      for (const r of gb.rows) {
        byStudent.set(r.studentId, r);
      }
    }
    rowMaps.set(asg.id, byStudent);

    const finals = gb
      ? gb.rows.map((r) => r.finalGrade).filter((g): g is number => g !== null)
      : [];
    const avg = finals.length > 0 ? round2(finals.reduce((sum, v) => sum + v, 0) / finals.length) : null;
    consolidatedSubjects.push({
      assignmentId: asg.id,
      subjectId: asg.subjectId,
      subjectCode: asg.subjectCode,
      subjectName: asg.subjectName,
      area: asg.area,
      teacherName: asg.teacherName,
      average: avg,
      passingCount: finals.filter((g) => g >= model.passThreshold).length,
      failingCount: finals.filter((g) => g < model.passThreshold).length,
      gradedCount: finals.length,
    });
  }

  const students: CourseConsolidatedStudent[] = enrolledStudents.map((stu) => {
    const gradesByAssignment: CourseConsolidatedStudent['gradesByAssignment'] = {};
    const validGrades: number[] = [];
    let passed = 0;
    let failed = 0;

    for (const sub of consolidatedSubjects) {
      const r = rowMaps.get(sub.assignmentId)?.get(stu.id);
      const finalGrade = r?.finalGrade ?? null;
      const isPassing = finalGrade !== null ? finalGrade >= model.passThreshold : null;
      gradesByAssignment[sub.assignmentId] = {
        finalGrade,
        procedural: r?.procedural ?? null,
        attitudinal: r?.attitudinal ?? null,
        performanceLevel: r?.performanceLevel ?? 'Sin notas',
        isPassing,
      };
      if (finalGrade !== null) {
        validGrades.push(finalGrade);
        if (finalGrade >= model.passThreshold) passed += 1;
        else failed += 1;
      }
    }

    const overallAverage =
      validGrades.length > 0
        ? round2(validGrades.reduce((sum, v) => sum + v, 0) / validGrades.length)
        : null;
    const overallLevel =
      overallAverage !== null ? classifyDecreto1290(overallAverage, model.passThreshold) : 'Sin notas';

    let status: CourseConsolidatedStudent['status'] = 'PENDIENTE';
    if (validGrades.length > 0) {
      if (failed === 0) status = 'APROBADO';
      else if (failed >= 3 || (overallAverage !== null && overallAverage < model.passThreshold)) {
        status = 'REPROBADO';
      } else {
        status = 'EN_RIESGO';
      }
    }

    return {
      studentId: stu.id,
      fullName: stu.fullName,
      documentNumber: stu.documentNumber,
      email: stu.email,
      gradesByAssignment,
      overallAverage,
      subjectsGraded: validGrades.length,
      subjectsPassed: passed,
      subjectsFailed: failed,
      overallLevel,
      status,
    };
  });

  const validStudentAvgs = students
    .map((s) => ({ fullName: s.fullName, average: s.overallAverage }))
    .filter((s): s is { fullName: string; average: number } => s.average !== null);

  const courseAverage =
    validStudentAvgs.length > 0
      ? round2(validStudentAvgs.reduce((sum, s) => sum + s.average, 0) / validStudentAvgs.length)
      : null;

  const approvedCount = students.filter((s) => s.status === 'APROBADO').length;
  const atRiskCount = students.filter((s) => s.status === 'EN_RIESGO').length;
  const failedCount = students.filter((s) => s.status === 'REPROBADO').length;
  const pendingCount = students.filter((s) => s.status === 'PENDIENTE').length;
  const gradedStudentsCount = approvedCount + atRiskCount + failedCount;
  const approvalRate =
    gradedStudentsCount > 0 ? Math.round((approvedCount / gradedStudentsCount) * 100) : 0;

  const bestStudent =
    validStudentAvgs.length > 0
      ? [...validStudentAvgs].sort((a, b) => b.average - a.average)[0]
      : null;

  const gradedSubjects = consolidatedSubjects.filter(
    (s): s is CourseConsolidatedSubject & { average: number } => s.average !== null
  );
  const lowestSubject =
    gradedSubjects.length > 0
      ? [...gradedSubjects]
          .sort((a, b) => a.average - b.average)
          .map((s) => ({ subjectName: s.subjectName, area: s.area, average: s.average }))[0]
      : null;

  const director = directorRows[0] ?? null;

  return {
    course: {
      id: courseRow.id,
      code: courseRow.code,
      name: courseRow.name,
      shift: courseRow.shift,
      academicYear: courseRow.academicYear,
      campusId: courseRow.campusId,
      campusName: courseRow.campusName,
      gradeId: courseRow.gradeId,
      gradeCode: courseRow.gradeCode,
      directorName: director?.fullName ?? null,
      directorDocument: director?.documentNumber ?? null,
    },
    period: {
      id: period.id,
      name: period.name,
      periodNumber: period.periodNumber,
      academicYear: period.academicYear,
    },
    model: {
      name: 'name' in model ? String(model.name) : 'SIEE Institucional',
      scaleMin: model.scaleMin,
      scaleMax: model.scaleMax,
      passThreshold: model.passThreshold,
      proceduralWeightPercent: model.proceduralWeight,
      attitudinalWeightPercent: model.attitudinalWeight,
    },
    subjects: consolidatedSubjects,
    students,
    summary: {
      totalStudents: students.length,
      courseAverage,
      approvedCount,
      atRiskCount,
      failedCount,
      pendingCount,
      approvalRate,
      bestStudent,
      lowestSubject,
    },
  };
}

export interface DiagnosticAnalyticsFilters {
  campusId?: number;
  gradeId?: number;
  courseId?: number;
  courseIds?: number[];
  shift?: string;
  studentUserId?: number;
  subjectId?: number;
  testId?: number;
  // Server-enforced immutable scope limits
  allowedCampusId?: number;
  allowedGradeId?: number;
  allowedStudentUserId?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export async function getDiagnosticWeaknessAnalytics(filters?: DiagnosticAnalyticsFilters) {
  const attempts = await db
    .select({
      attemptId: diagnosticAttempts.id,
      testId: diagnosticAttempts.testId,
      testTitle: diagnosticTests.title,
      courseId: diagnosticAttempts.courseId,
      courseCode: courses.code,
      gradeId: courses.gradeId,
      gradeCode: grades.code,
      campusId: courses.campusId,
      campusName: campuses.name,
      shift: courses.shift,
      subjectId: diagnosticAttempts.subjectId,
      studentUserId: diagnosticAttempts.studentUserId,
      studentName: users.fullName,
      studentDocument: users.documentNumber,
      scoreScaled: diagnosticAttempts.scoreScaled,
      correctCount: diagnosticAttempts.correctCount,
      totalQuestions: diagnosticAttempts.totalQuestions,
      submittedAt: diagnosticAttempts.submittedAt,
    })
    .from(diagnosticAttempts)
    .innerJoin(courses, eq(diagnosticAttempts.courseId, courses.id))
    .innerJoin(grades, eq(courses.gradeId, grades.id))
    .innerJoin(campuses, eq(courses.campusId, campuses.id))
    .innerJoin(users, eq(diagnosticAttempts.studentUserId, users.id))
    .leftJoin(diagnosticTests, eq(diagnosticAttempts.testId, diagnosticTests.id));

  const filteredAttempts = attempts.filter((a) => {
    // Hard server-enforced scope first
    if (filters?.allowedStudentUserId && a.studentUserId !== filters.allowedStudentUserId) return false;
    if (filters?.allowedCampusId && a.campusId !== filters.allowedCampusId) return false;
    if (filters?.allowedGradeId && a.gradeId !== filters.allowedGradeId) return false;
    // User-selected filters within scope
    if (filters?.campusId && a.campusId !== filters.campusId) return false;
    if (filters?.gradeId && a.gradeId !== filters.gradeId) return false;
    if (filters?.courseId && a.courseId !== filters.courseId) return false;
    if (filters?.courseIds && filters.courseIds.length > 0 && !filters.courseIds.includes(a.courseId)) return false;
    if (filters?.shift && a.shift.toLowerCase() !== filters.shift.toLowerCase()) return false;
    if (filters?.studentUserId && a.studentUserId !== filters.studentUserId) return false;
    if (filters?.subjectId && a.subjectId !== filters.subjectId) return false;
    if (filters?.testId && a.testId !== filters.testId) return false;
    return true;
  });

  const attemptIds = filteredAttempts.map((a) => a.attemptId);
  const scores = filteredAttempts.map((a) => a.scoreScaled);
  const stats = computeDescriptiveStats(scores);

  const emptyResult = {
    totalAttempts: 0,
    averageScore: 0,
    stats,
    byArea: [],
    byCompetency: [],
    byDba: [],
    byComponent: [],
    byLevel: [],
    byEvidence: [],
    byCourse: [],
    byGrade: [],
    byShift: [],
    byCampus: [],
    byStudent: [],
    testHistory: [],
    externalComparisons: [],
    recentAttempts: [],
  };

  if (attemptIds.length === 0) {
    return emptyResult;
  }

  const answersRows = await db
    .select({
      attemptId: diagnosticAnswers.attemptId,
      isCorrect: diagnosticAnswers.isCorrect,
      area: questionBank.area,
      subjectArea: subjects.area,
      competency: questionBank.competency,
      component: questionBank.component,
      level: questionBank.level,
      difficulty: questionBank.difficulty,
      evidence: questionBank.evidence,
      dbaText: questionBank.dbaText,
      dbaCode: dbaCatalog.dbaCode,
      dbaStatement: dbaCatalog.statement,
    })
    .from(diagnosticAnswers)
    .innerJoin(questionBank, eq(diagnosticAnswers.questionId, questionBank.id))
    .leftJoin(subjects, eq(questionBank.subjectId, subjects.id))
    .leftJoin(dbaCatalog, eq(questionBank.dbaId, dbaCatalog.id))
    .where(inArray(diagnosticAnswers.attemptId, attemptIds));

  const aggregate = (keyFn: (r: typeof answersRows[number]) => { key: string; label?: string }) => {
    const map = new Map<string, { name: string; detail: string; total: number; correct: number }>();
    for (const r of answersRows) {
      const { key, label } = keyFn(r);
      const safeKey = key.trim() || 'No especificado';
      const curr = map.get(safeKey) ?? { name: safeKey, detail: label ?? '', total: 0, correct: 0 };
      curr.total += 1;
      if (r.isCorrect) curr.correct += 1;
      map.set(safeKey, curr);
    }
    return Array.from(map.values())
      .map((item) => ({
        name: item.name,
        detail: item.detail,
        total: item.total,
        correct: item.correct,
        accuracyPct: Math.round((item.correct / item.total) * 100),
        weaknessPct: Math.round(((item.total - item.correct) / item.total) * 100),
      }))
      .sort((a, b) => a.accuracyPct - b.accuracyPct);
  };

  // Group summaries
  const courseMap = new Map<number, {
    courseId: number; courseCode: string; gradeCode: string; campusId: number; campusName: string; shift: string;
    count: number; sumScore: number;
  }>();
  const gradeMap = new Map<string, { gradeCode: string; count: number; sumScore: number }>();
  const shiftMap = new Map<string, { shift: string; count: number; sumScore: number }>();
  const campusMap = new Map<number, { campusId: number; campusName: string; count: number; sumScore: number }>();
  const studentMap = new Map<number, {
    studentUserId: number; fullName: string; documentNumber: string; courseCode: string; shift: string; campusName: string;
    count: number; sumScore: number; lastAttemptAt: Date;
  }>();
  const testMap = new Map<string, {
    testId: number | null; title: string; date: Date; count: number; sumScore: number;
  }>();

  for (const a of filteredAttempts) {
    // Course
    const c = courseMap.get(a.courseId) ?? {
      courseId: a.courseId,
      courseCode: a.courseCode,
      gradeCode: a.gradeCode,
      campusId: a.campusId,
      campusName: a.campusName,
      shift: a.shift,
      count: 0,
      sumScore: 0,
    };
    c.count += 1;
    c.sumScore += a.scoreScaled;
    courseMap.set(a.courseId, c);

    // Grade
    const g = gradeMap.get(a.gradeCode) ?? { gradeCode: a.gradeCode, count: 0, sumScore: 0 };
    g.count += 1;
    g.sumScore += a.scoreScaled;
    gradeMap.set(a.gradeCode, g);

    // Shift
    const sh = shiftMap.get(a.shift) ?? { shift: a.shift, count: 0, sumScore: 0 };
    sh.count += 1;
    sh.sumScore += a.scoreScaled;
    shiftMap.set(a.shift, sh);

    // Campus
    const cp = campusMap.get(a.campusId) ?? { campusId: a.campusId, campusName: a.campusName, count: 0, sumScore: 0 };
    cp.count += 1;
    cp.sumScore += a.scoreScaled;
    campusMap.set(a.campusId, cp);

    // Student
    const st = studentMap.get(a.studentUserId) ?? {
      studentUserId: a.studentUserId,
      fullName: a.studentName,
      documentNumber: a.studentDocument,
      courseCode: a.courseCode,
      shift: a.shift,
      campusName: a.campusName,
      count: 0,
      sumScore: 0,
      lastAttemptAt: a.submittedAt,
    };
    st.count += 1;
    st.sumScore += a.scoreScaled;
    if (a.submittedAt > st.lastAttemptAt) st.lastAttemptAt = a.submittedAt;
    studentMap.set(a.studentUserId, st);

    // Test history key
    const tKey = a.testId ? `test-${a.testId}` : `month-${a.submittedAt.toISOString().slice(0, 7)}`;
    const t = testMap.get(tKey) ?? {
      testId: a.testId ?? null,
      title: a.testTitle || `Diagnóstico ${a.submittedAt.toISOString().slice(0, 10)}`,
      date: a.submittedAt,
      count: 0,
      sumScore: 0,
    };
    t.count += 1;
    t.sumScore += a.scoreScaled;
    if (a.submittedAt < t.date) t.date = a.submittedAt;
    testMap.set(tKey, t);
  }

  const sortedHistoryRaw = Array.from(testMap.values()).sort((a, b) => a.date.getTime() - b.date.getTime());
  const testHistory = sortedHistoryRaw.map((item, idx) => {
    const avg = round2(item.sumScore / item.count);
    const prevAvg = idx > 0 ? round2(sortedHistoryRaw[idx - 1].sumScore / sortedHistoryRaw[idx - 1].count) : null;
    return {
      testId: item.testId,
      title: item.title,
      date: item.date.toISOString(),
      attempts: item.count,
      averageScore: avg,
      deltaVsPrevious: prevAvg !== null ? round2(avg - prevAvg) : null,
    };
  });

  // External averages comparison (respecting campus/student scope)
  const extRows = await db.select().from(externalAverages).where(eq(externalAverages.active, true));
  const scopedExt = extRows.filter((e) => {
    if (filters?.allowedStudentUserId) {
      return e.scopeType === 'ESTUDIANTE' && e.studentUserId === filters.allowedStudentUserId;
    }
    if (filters?.allowedCampusId && e.campusId && e.campusId !== filters.allowedCampusId) {
      return false;
    }
    if (filters?.campusId && e.campusId && e.campusId !== filters.campusId) {
      return false;
    }
    return true;
  });

  const externalComparisons = scopedExt.map((e) => {
    const scaleMax = e.scaleMax > 0 ? e.scaleMax : 5;
    const externalScore5 = round2((e.averageScore / scaleMax) * 5);
    let internalScore5: number | null = null;
    let scopeValue = 'Institucional';

    if (e.scopeType === 'CURSO' && e.courseCode) {
      scopeValue = `Curso ${e.courseCode}`;
      const match = Array.from(courseMap.values()).find((c) => c.courseCode === e.courseCode);
      if (match) internalScore5 = round2(match.sumScore / match.count);
    } else if (e.scopeType === 'GRADO' && e.gradeCode) {
      scopeValue = `Grado ${e.gradeCode}°`;
      const match = gradeMap.get(e.gradeCode);
      if (match) internalScore5 = round2(match.sumScore / match.count);
    } else if (e.scopeType === 'JORNADA' && e.shift) {
      scopeValue = `Jornada ${e.shift}`;
      const match = shiftMap.get(e.shift);
      if (match) internalScore5 = round2(match.sumScore / match.count);
    } else if (e.scopeType === 'SEDE' && e.campusId) {
      const match = campusMap.get(e.campusId);
      scopeValue = match ? match.campusName : `Sede #${e.campusId}`;
      if (match) internalScore5 = round2(match.sumScore / match.count);
    } else if (e.scopeType === 'ESTUDIANTE' && e.studentUserId) {
      const match = studentMap.get(e.studentUserId);
      scopeValue = match ? match.fullName : `Estudiante #${e.studentUserId}`;
      if (match) internalScore5 = round2(match.sumScore / match.count);
    }

    return {
      externalId: e.id,
      label: e.label,
      scopeType: e.scopeType,
      scopeValue,
      area: e.area,
      examDate: e.examDate,
      externalScore5,
      internalScore5,
      gap: internalScore5 !== null ? round2(internalScore5 - externalScore5) : null,
    };
  });

  const recentAttempts = [...filteredAttempts]
    .sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime())
    .slice(0, 40)
    .map((a) => ({
      attemptId: a.attemptId,
      testId: a.testId ?? null,
      testTitle: a.testTitle || 'Prueba diagnóstica',
      studentName: a.studentName,
      courseCode: a.courseCode,
      shift: a.shift,
      campusName: a.campusName,
      correctCount: a.correctCount,
      totalQuestions: a.totalQuestions,
      scoreScaled: a.scoreScaled,
      submittedAt: a.submittedAt.toISOString(),
    }));

  return {
    totalAttempts: filteredAttempts.length,
    averageScore: stats.mean,
    stats,
    byArea: aggregate((r) => ({ key: r.area || r.subjectArea || 'General' })),
    byCompetency: aggregate((r) => ({ key: r.competency })),
    byComponent: aggregate((r) => ({ key: r.component })),
    byDba: aggregate((r) => ({
      key: r.dbaCode || (r.dbaText ? r.dbaText.slice(0, 36) : 'Sin DBA'),
      label: r.dbaText || r.dbaStatement || '',
    })),
    byLevel: aggregate((r) => ({
      key: r.level || (r.difficulty === 'BASICO' ? 'Básico' : r.difficulty === 'AVANZADO' ? 'Avanzado' : 'Medio'),
    })),
    byEvidence: aggregate((r) => ({ key: r.evidence || 'Evidencia no especificada' })),
    byCourse: Array.from(courseMap.values())
      .map((c) => ({
        courseId: c.courseId,
        courseCode: c.courseCode,
        gradeCode: c.gradeCode,
        campusId: c.campusId,
        campusName: c.campusName,
        shift: c.shift,
        attempts: c.count,
        averageScore: round2(c.sumScore / c.count),
      }))
      .sort((a, b) => a.courseCode.localeCompare(b.courseCode)),
    byGrade: Array.from(gradeMap.values()).map((g) => ({
      gradeCode: g.gradeCode,
      attempts: g.count,
      averageScore: round2(g.sumScore / g.count),
    })),
    byShift: Array.from(shiftMap.values()).map((s) => ({
      shift: s.shift,
      attempts: s.count,
      averageScore: round2(s.sumScore / s.count),
    })),
    byCampus: Array.from(campusMap.values()).map((c) => ({
      campusId: c.campusId,
      campusName: c.campusName,
      attempts: c.count,
      averageScore: round2(c.sumScore / c.count),
    })),
    byStudent: Array.from(studentMap.values())
      .map((st) => ({
        studentUserId: st.studentUserId,
        fullName: st.fullName,
        documentNumber: st.documentNumber,
        courseCode: st.courseCode,
        shift: st.shift,
        campusName: st.campusName,
        attempts: st.count,
        averageScore: round2(st.sumScore / st.count),
        lastAttemptAt: st.lastAttemptAt.toISOString(),
      }))
      .sort((a, b) => a.averageScore - b.averageScore),
    testHistory,
    externalComparisons,
    recentAttempts,
  };
}

export async function logAudit(params: {
  entityType: string;
  entityId: string | number;
  studentUserId?: number | null;
  courseId?: number | null;
  action: string;
  previousValue?: string;
  newValue?: string;
  reason?: string;
  performedBy?: number | null;
  performedByEmail?: string;
}) {
  await db.insert(auditLogs).values({
    entityType: params.entityType,
    entityId: String(params.entityId),
    studentUserId: params.studentUserId ?? null,
    courseId: params.courseId ?? null,
    action: params.action,
    previousValue: params.previousValue ?? '',
    newValue: params.newValue ?? '',
    reason: params.reason ?? '',
    performedBy: params.performedBy ?? null,
    performedByEmail: params.performedByEmail ?? 'system',
  });
}

export async function getRecentAuditLogs(limit = 100, studentUserId?: number) {
  if (studentUserId) {
    return db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.studentUserId, studentUserId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);
  }
  return db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit);
}

/**
 * Rebalances weightPercent equally (sum = 100.00%) across all active procedural
 * activities for the given assignment and period.
 */
export async function rebalanceProceduralWeights(assignmentId: number, periodId: number): Promise<number[]> {
  const activeActs = await db
    .select({ id: proceduralActivities.id })
    .from(proceduralActivities)
    .where(
      and(
        eq(proceduralActivities.assignmentId, assignmentId),
        eq(proceduralActivities.periodId, periodId),
        eq(proceduralActivities.active, true)
      )
    )
    .orderBy(proceduralActivities.dueDate, proceduralActivities.id);

  const weights = computeEqualWeights(activeActs.length);
  for (let i = 0; i < activeActs.length; i++) {
    await db
      .update(proceduralActivities)
      .set({ weightPercent: weights[i] })
      .where(eq(proceduralActivities.id, activeActs[i].id));
  }
  return weights;
}

export interface GradeNotificationRecipient {
  userId: number;
  fullName: string;
  email: string;
  role: 'DOCENTE' | 'COORDINADOR';
}

/**
 * Resolves the assigned subject teacher AND all active coordinators assigned
 * to the course's campus and shift (supports multi-sede/jornada coordinator assignments).
 */
export async function findCourseNotificationRecipients(
  courseId: number,
  teacherUserId: number
): Promise<GradeNotificationRecipient[]> {
  const [course] = await db.select().from(courses).where(eq(courses.id, courseId)).limit(1);
  if (!course) return [];

  const [teacherRow, allCoords, allCoordAssigns] = await Promise.all([
    db.select().from(users).where(and(eq(users.id, teacherUserId), eq(users.active, true))).limit(1),
    db.select().from(users).where(and(eq(users.role, 'COORDINADOR'), eq(users.active, true))),
    db.select().from(coordinatorAssignments).where(eq(coordinatorAssignments.active, true)),
  ]);

  const result: GradeNotificationRecipient[] = [];
  const seenIds = new Set<number>();

  if (teacherRow[0]) {
    result.push({
      userId: teacherRow[0].id,
      fullName: teacherRow[0].fullName,
      email: teacherRow[0].email,
      role: 'DOCENTE',
    });
    seenIds.add(teacherRow[0].id);
  }

  const courseShift = (course.shift || '').trim().toLowerCase();
  for (const coord of allCoords) {
    if (seenIds.has(coord.id)) continue;
    const myScopes = allCoordAssigns.filter((ca) => ca.coordinatorUserId === coord.id);
    const matches =
      myScopes.length > 0
        ? myScopes.some((sc) => {
            if (sc.campusId !== course.campusId) return false;
            const scShift = (sc.shift || '').trim().toLowerCase();
            return !scShift || scShift === 'todas' || scShift === 'todos' || scShift === courseShift;
          })
        : coord.campusId === course.campusId;
    if (matches) {
      result.push({
        userId: coord.id,
        fullName: coord.fullName,
        email: coord.email,
        role: 'COORDINADOR',
      });
      seenIds.add(coord.id);
    }
  }

  return result;
}

export async function createNotificationsBatch(
  entries: Array<typeof notifications.$inferInsert>
) {
  if (entries.length === 0) return [];
  return db.insert(notifications).values(entries).returning();
}
