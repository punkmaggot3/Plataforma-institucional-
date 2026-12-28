import { Router, type Response } from 'express';
import { eq, ne, sql } from 'drizzle-orm';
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
  diagnosticTests,
  enrollments,
  environmentalCriteria,
  environmentalLogs,
  externalAverages,
  grades,
  gradingModels,
  heteroCauses,
  heteroEvents,
  improvementDeadlines,
  improvementPlans,
  improvementRecords,
  institutions,
  notifications,
  passwordResetTokens,
  periods,
  proceduralActivities,
  proceduralScores,
  questionBank,
  questionContexts,
  quizAnswers,
  quizParticipants,
  quizSessions,
  subjects,
  teacherAssignments,
  transfers,
  userSessions,
  users,
} from '../db/schema.ts';
import { requireAuth, requireRoles, type AuthRequest } from '../middleware/auth.ts';
import { toCsv } from '../shared/csv.ts';
import { logAudit } from './gradebook.ts';
import { verifyPassword } from './password.ts';

export const maintenanceRouter = Router();

function sendError(res: Response, status: number, message: string, err?: unknown) {
  if (err) console.error(`[MAINT ${status}] ${message}:`, err);
  res.status(status).json({ error: message });
}

interface TableMeta {
  key: string;
  label: string;
  group: string;
  description: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: any;
  // Child tables that depend on this table (deleted automatically if this table is reset)
  dependents: string[];
  protectedOnFullReset?: boolean;
}

// Strict allowlist ordered from child tables to parent tables so deletes respect FK dependencies.
const TABLE_CATALOG: TableMeta[] = [
  // Trazabilidad (primero porque referencia a users.id)
  { key: 'notifications', label: 'Notificaciones institucionales', group: 'Trazabilidad', description: 'Alertas por cambios de nota justificados por Rectoría', table: notifications, dependents: [] },
  { key: 'audit_logs', label: 'Bitácora de auditoría', group: 'Trazabilidad', description: 'Registro histórico de cambios', table: auditLogs, dependents: [] },

  // Quiz en vivo
  { key: 'quiz_answers', label: 'Respuestas de quiz en vivo', group: 'Quizzes tipo Kahoot', description: 'Respuestas registradas en sesiones en vivo', table: quizAnswers, dependents: [] },
  { key: 'quiz_participants', label: 'Participantes de quiz', group: 'Quizzes tipo Kahoot', description: 'Estudiantes conectados y puntajes de salas', table: quizParticipants, dependents: ['quiz_answers'] },
  { key: 'quiz_sessions', label: 'Salas de quiz en vivo', group: 'Quizzes tipo Kahoot', description: 'Configuración e historial de quizzes Kahoot', table: quizSessions, dependents: ['quiz_participants', 'quiz_answers'] },

  // Pruebas diagnósticas ICFES
  { key: 'diagnostic_answers', label: 'Respuestas diagnósticas', group: 'Pruebas diagnósticas e ICFES', description: 'Respuestas por pregunta de intentos ICFES', table: diagnosticAnswers, dependents: [] },
  { key: 'diagnostic_attempts', label: 'Intentos diagnósticos', group: 'Pruebas diagnósticas e ICFES', description: 'Puntajes ICFES, tiempos y planes de mejora', table: diagnosticAttempts, dependents: ['diagnostic_answers'] },
  { key: 'diagnostic_tests', label: 'Pruebas diagnósticas', group: 'Pruebas diagnósticas e ICFES', description: 'Exámenes ICFES creados por grado y periodo', table: diagnosticTests, dependents: ['diagnostic_attempts', 'diagnostic_answers'] },
  { key: 'external_averages', label: 'Promedios externos', group: 'Pruebas diagnósticas e ICFES', description: 'Resultados externos para análisis comparativo', table: externalAverages, dependents: [] },
  { key: 'question_bank', label: 'Banco de preguntas (14 col.)', group: 'Pruebas diagnósticas e ICFES', description: 'Preguntas activas e inactivas por grado y área', table: questionBank, dependents: ['diagnostic_answers'] },
  { key: 'question_contexts', label: 'Contextos compartidos ICFES 1+3', group: 'Pruebas diagnósticas e ICFES', description: 'Lecturas e imágenes vinculadas a grupos de preguntas', table: questionContexts, dependents: ['question_bank', 'diagnostic_answers'] },
  { key: 'dba_catalog', label: 'Catálogo DBA', group: 'Pruebas diagnósticas e ICFES', description: 'Derechos Básicos de Aprendizaje de referencia', table: dbaCatalog, dependents: [] },

  // Planes de mejoramiento
  { key: 'improvement_records', label: 'Seguimiento planes de mejoramiento', group: 'Planes de mejoramiento', description: 'Notas finales, momentos, evaluaciones y confirmaciones', table: improvementRecords, dependents: [] },
  { key: 'improvement_plans', label: 'Planes de mejoramiento', group: 'Planes de mejoramiento', description: 'Planes PDF o editor con directrices de docentes', table: improvementPlans, dependents: ['improvement_records'] },
  { key: 'improvement_deadlines', label: 'Plazos planes de mejoramiento', group: 'Planes de mejoramiento', description: 'Fechas límite definidas por Coordinación/Rectoría', table: improvementDeadlines, dependents: ['improvement_plans', 'improvement_records'] },

  // Calificaciones y SIEE
  { key: 'procedural_scores', label: 'Notas procedimentales', group: 'Calificaciones y convivencia (SIEE)', description: 'Calificaciones por estudiante y actividad', table: proceduralScores, dependents: [] },
  { key: 'procedural_activities', label: 'Actividades procedimentales', group: 'Calificaciones y convivencia (SIEE)', description: 'Talleres, quizzes, tareas y evaluaciones', table: proceduralActivities, dependents: ['procedural_scores'] },
  { key: 'auto_eval_responses', label: 'Respuestas de autoevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Puntajes por criterio en autoevaluación', table: autoEvalResponses, dependents: [] },
  { key: 'auto_eval_submissions', label: 'Envíos de autoevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Autoevaluaciones completadas por periodo', table: autoEvalSubmissions, dependents: ['auto_eval_responses'] },
  { key: 'auto_eval_rubrics', label: 'Rúbricas de autoevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Criterios y ponderaciones de autoevaluación', table: autoEvalRubrics, dependents: ['auto_eval_responses'] },
  { key: 'hetero_events', label: 'Eventos de heteroevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Llamados de atención y ajustes con fecha', table: heteroEvents, dependents: [] },
  { key: 'hetero_causes', label: 'Causales de heteroevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Catálogo de causales y descuentos', table: heteroCauses, dependents: ['hetero_events'] },
  { key: 'coeval_records', label: 'Registros de coevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Valoraciones de coevaluación registradas', table: coevalRecords, dependents: [] },
  { key: 'coeval_indicators', label: 'Indicadores de coevaluación', group: 'Calificaciones y convivencia (SIEE)', description: 'Indicadores creados por materia y curso', table: coevalIndicators, dependents: ['coeval_records'] },
  { key: 'environmental_logs', label: 'Registros semáforo ambiental', group: 'Calificaciones y convivencia (SIEE)', description: 'Reportes diarios verde/amarillo/rojo', table: environmentalLogs, dependents: [] },
  { key: 'environmental_criteria', label: 'Criterios semáforo ambiental', group: 'Calificaciones y convivencia (SIEE)', description: 'Aspectos ambientales evaluados por clase', table: environmentalCriteria, dependents: ['environmental_logs'] },

  // Estructura académica
  { key: 'transfers', label: 'Historial de traslados', group: 'Estructura académica', description: 'Cambios de curso, jornada o grado', table: transfers, dependents: [] },
  { key: 'enrollments', label: 'Matrículas', group: 'Estructura académica', description: 'Estudiantes matriculados por curso y año', table: enrollments, dependents: [] },
  {
    key: 'teacher_assignments',
    label: 'Asignaciones docente–materia–curso',
    group: 'Estructura académica',
    description: 'Carga académica de docentes',
    table: teacherAssignments,
    dependents: [
      'improvement_records', 'improvement_plans',
      'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'procedural_activities',
      'auto_eval_responses', 'auto_eval_submissions', 'auto_eval_rubrics',
      'hetero_events', 'coeval_records', 'coeval_indicators', 'environmental_logs',
    ],
  },
  {
    key: 'coordinator_assignments',
    label: 'Asignaciones de coordinadores',
    group: 'Estructura académica',
    description: 'Sedes y jornadas asignadas a cada coordinador',
    table: coordinatorAssignments,
    dependents: [],
  },
  {
    key: 'courses',
    label: 'Cursos',
    group: 'Estructura académica',
    description: 'Cursos creados por sede, grado y jornada',
    table: courses,
    dependents: [
      'improvement_records', 'improvement_plans',
      'transfers', 'enrollments', 'diagnostic_answers', 'diagnostic_attempts',
      'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'procedural_activities',
      'auto_eval_responses', 'auto_eval_submissions', 'auto_eval_rubrics',
      'hetero_events', 'coeval_records', 'coeval_indicators', 'environmental_logs',
      'teacher_assignments',
    ],
  },
  {
    key: 'subjects',
    label: 'Materias',
    group: 'Estructura académica',
    description: 'Asignaturas institucionales y áreas',
    table: subjects,
    dependents: [
      'improvement_records', 'improvement_plans',
      'diagnostic_answers', 'diagnostic_attempts', 'question_bank',
      'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'procedural_activities',
      'auto_eval_responses', 'auto_eval_submissions', 'auto_eval_rubrics',
      'hetero_events', 'coeval_records', 'coeval_indicators', 'environmental_logs',
      'teacher_assignments',
    ],
  },
  {
    key: 'grades',
    label: 'Grados',
    group: 'Estructura académica',
    description: 'Grados escolares (6°, 7°, 8°, etc.)',
    table: grades,
    dependents: [
      'improvement_records', 'improvement_plans',
      'diagnostic_answers', 'diagnostic_attempts', 'diagnostic_tests',
      'transfers', 'enrollments', 'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'procedural_activities',
      'auto_eval_responses', 'auto_eval_submissions', 'auto_eval_rubrics',
      'hetero_events', 'coeval_records', 'coeval_indicators', 'environmental_logs',
      'teacher_assignments', 'courses',
    ],
  },
  {
    key: 'periods',
    label: 'Periodos académicos',
    group: 'Estructura académica',
    description: 'Periodos 1, 2 y 3 por año lectivo',
    table: periods,
    dependents: [
      'improvement_records', 'improvement_plans', 'improvement_deadlines',
      'diagnostic_answers', 'diagnostic_attempts', 'diagnostic_tests',
      'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'procedural_activities',
      'auto_eval_responses', 'auto_eval_submissions',
      'hetero_events', 'coeval_records', 'environmental_logs',
    ],
  },
  {
    key: 'campuses',
    label: 'Sedes educativas',
    group: 'Estructura académica',
    description: 'Sedes de la institución (reasigna o elimina sus cursos primero)',
    table: campuses,
    dependents: [
      'improvement_records', 'improvement_plans', 'improvement_deadlines',
      'diagnostic_answers', 'diagnostic_attempts', 'diagnostic_tests',
      'transfers', 'enrollments', 'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'procedural_activities',
      'auto_eval_responses', 'auto_eval_submissions', 'auto_eval_rubrics',
      'hetero_events', 'coeval_records', 'coeval_indicators', 'environmental_logs',
      'teacher_assignments', 'coordinator_assignments', 'courses',
    ],
  },
  {
    key: 'grading_models',
    label: 'Modelos de calificación SIEE',
    group: 'Estructura académica',
    description: 'Escalas y ponderaciones 70%/30%',
    table: gradingModels,
    dependents: [],
  },

  // Usuarios y seguridad
  { key: 'password_reset_tokens', label: 'Códigos de recuperación de clave', group: 'Usuarios y seguridad', description: 'Tokens temporales de un solo uso', table: passwordResetTokens, dependents: [] },
  { key: 'user_sessions', label: 'Sesiones activas', group: 'Usuarios y seguridad', description: 'Se conserva la sesión del Rector actual', table: userSessions, dependents: [], protectedOnFullReset: true },
  {
    key: 'users',
    label: 'Usuarios (excepto Rector actual)',
    group: 'Usuarios y seguridad',
    description: 'Estudiantes, docentes y otros coordinadores/rectores; conserva tu cuenta Rector',
    table: users,
    dependents: [
      'password_reset_tokens', 'user_sessions',
      'improvement_records', 'improvement_plans', 'improvement_deadlines',
      'question_contexts',
      'transfers', 'enrollments', 'diagnostic_answers', 'diagnostic_attempts',
      'quiz_answers', 'quiz_participants', 'quiz_sessions',
      'procedural_scores', 'auto_eval_responses', 'auto_eval_submissions',
      'hetero_events', 'coeval_records', 'teacher_assignments', 'coordinator_assignments', 'notifications',
    ],
    protectedOnFullReset: true,
  },
];

const TABLE_MAP = new Map<string, TableMeta>(TABLE_CATALOG.map((t) => [t.key, t]));
const DELETE_ORDER = TABLE_CATALOG.map((t) => t.key);

// Never leak credential hashes in exported backups
function redactSensitiveRow(tableKey: string, row: Record<string, unknown>): Record<string, unknown> {
  if (tableKey === 'users') {
    const { passwordHash: _ph, ...safe } = row;
    return safe;
  }
  if (tableKey === 'password_reset_tokens') {
    const { codeHash: _ch, ...safe } = row;
    return safe;
  }
  if (tableKey === 'user_sessions') {
    const { tokenHash: _th, ...safe } = row;
    return safe;
  }
  return row;
}

function expandWithDependents(selectedKeys: string[]): string[] {
  const expanded = new Set<string>();
  const queue = [...selectedKeys];
  while (queue.length > 0) {
    const key = queue.shift()!;
    const meta = TABLE_MAP.get(key);
    if (!meta || expanded.has(key)) continue;
    expanded.add(key);
    for (const dep of meta.dependents) {
      if (!expanded.has(dep)) queue.push(dep);
    }
  }
  return DELETE_ORDER.filter((k) => expanded.has(k));
}

async function runIntegrityChecks() {
  const res = await db.execute(sql`
    SELECT 'orphan_courses_campus' AS check_name, count(*)::int AS issues FROM courses c LEFT JOIN campuses cp ON c.campus_id = cp.id WHERE cp.id IS NULL
    UNION ALL SELECT 'orphan_courses_grade', count(*)::int FROM courses c LEFT JOIN grades g ON c.grade_id = g.id WHERE g.id IS NULL
    UNION ALL SELECT 'orphan_enrollments_student', count(*)::int FROM enrollments e LEFT JOIN users u ON e.student_user_id = u.id WHERE u.id IS NULL
    UNION ALL SELECT 'orphan_enrollments_course', count(*)::int FROM enrollments e LEFT JOIN courses c ON e.course_id = c.id WHERE c.id IS NULL
    UNION ALL SELECT 'orphan_assignments_teacher', count(*)::int FROM teacher_assignments ta LEFT JOIN users u ON ta.teacher_user_id = u.id WHERE u.id IS NULL
    UNION ALL SELECT 'orphan_assignments_subject', count(*)::int FROM teacher_assignments ta LEFT JOIN subjects s ON ta.subject_id = s.id WHERE s.id IS NULL
    UNION ALL SELECT 'orphan_assignments_course', count(*)::int FROM teacher_assignments ta LEFT JOIN courses c ON ta.course_id = c.id WHERE c.id IS NULL
    UNION ALL SELECT 'orphan_diag_answers_attempt', count(*)::int FROM diagnostic_answers da LEFT JOIN diagnostic_attempts a ON da.attempt_id = a.id WHERE a.id IS NULL
    UNION ALL SELECT 'orphan_diag_answers_question', count(*)::int FROM diagnostic_answers da LEFT JOIN question_bank q ON da.question_id = q.id WHERE q.id IS NULL
    UNION ALL SELECT 'orphan_proc_scores_activity', count(*)::int FROM procedural_scores ps LEFT JOIN procedural_activities pa ON ps.activity_id = pa.id WHERE pa.id IS NULL
    UNION ALL SELECT 'orphan_quiz_answers_session', count(*)::int FROM quiz_answers qa LEFT JOIN quiz_sessions qs ON qa.session_id = qs.id WHERE qs.id IS NULL
    UNION ALL SELECT 'legacy_obj_area_scores', count(*)::int FROM diagnostic_attempts WHERE icfes_area_scores_json = '{}'
  `);
  const labels: Record<string, string> = {
    orphan_courses_campus: 'Cursos sin sede válida',
    orphan_courses_grade: 'Cursos sin grado válido',
    orphan_enrollments_student: 'Matrículas sin estudiante',
    orphan_enrollments_course: 'Matrículas sin curso',
    orphan_assignments_teacher: 'Asignaciones sin docente',
    orphan_assignments_subject: 'Asignaciones sin materia',
    orphan_assignments_course: 'Asignaciones sin curso',
    orphan_diag_answers_attempt: 'Respuestas diagnósticas sin intento',
    orphan_diag_answers_question: 'Respuestas diagnósticas sin pregunta',
    orphan_proc_scores_activity: 'Notas sin actividad',
    orphan_quiz_answers_session: 'Respuestas de quiz sin sala',
    legacy_obj_area_scores: 'Intentos con formato antiguo de áreas',
  };
  return (res.rows as Array<{ check_name: string; issues: number }>).map((r) => ({
    key: r.check_name,
    label: labels[r.check_name] ?? r.check_name,
    issues: Number(r.issues) || 0,
  }));
}

// ---------- LIVE STATUS & INTEGRITY CHECK (RECTOR ONLY) ----------
maintenanceRouter.get(
  '/admin/database/status',
  requireAuth,
  requireRoles('RECTOR'),
  async (_req: AuthRequest, res) => {
    try {
      await db.execute(sql`SELECT 1`);
      const instRows = await db.select({ count: sql<number>`count(*)::int` }).from(institutions);
      const counts = await Promise.all(
        TABLE_CATALOG.map(async (meta) => {
          const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(meta.table);
          return {
            key: meta.key,
            label: meta.label,
            group: meta.group,
            description: meta.description,
            dependents: meta.dependents,
            protectedOnFullReset: Boolean(meta.protectedOnFullReset),
            rowCount: Number(row?.count ?? 0),
          };
        })
      );
      const checks = await runIntegrityChecks();
      const totalIssues = checks.reduce((sum, c) => sum + c.issues, 0);
      const totalRows = counts.reduce((sum, t) => sum + t.rowCount, 0) + Number(instRows[0]?.count ?? 0);

      res.json({
        connected: true,
        checkedAt: new Date().toISOString(),
        institutionsCount: Number(instRows[0]?.count ?? 0),
        tablesCount: counts.length + 1, // + institutions
        totalRows,
        totalIssues,
        checks,
        tables: counts,
      });
    } catch (err) {
      sendError(res, 500, 'No se pudo verificar el estado de la base de datos.', err);
    }
  }
);

// ---------- EXPORT BACKUP BEFORE RESET (JSON OR CSV, RECTOR ONLY) ----------
maintenanceRouter.post(
  '/admin/database/export',
  requireAuth,
  requireRoles('RECTOR'),
  async (req: AuthRequest, res) => {
    const schema = z.object({
      tables: z.array(z.string()).optional(),
      format: z.enum(['json', 'csv']).optional().default('json'),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(res, 400, 'Parámetros de exportación inválidos.');

    try {
      const requested =
        parsed.data.tables && parsed.data.tables.length > 0
          ? parsed.data.tables.filter((k) => TABLE_MAP.has(k))
          : DELETE_ORDER;

      if (requested.length === 0) {
        return sendError(res, 400, 'Selecciona al menos una tabla válida para exportar.');
      }

      const data: Record<string, Record<string, unknown>[]> = {};
      const rowCounts: Record<string, number> = {};

      // Include base institution metadata when exporting all tables
      if (!parsed.data.tables || parsed.data.tables.length === 0) {
        const instRows = await db.select().from(institutions);
        data.institutions = instRows as unknown as Record<string, unknown>[];
        rowCounts.institutions = instRows.length;
      }

      for (const key of requested) {
        const meta = TABLE_MAP.get(key)!;
        const rows = (await db.select().from(meta.table)) as Array<Record<string, unknown>>;
        const sanitized = rows.map((r) => redactSensitiveRow(key, r));
        data[key] = sanitized;
        rowCounts[key] = sanitized.length;
      }

      await logAudit({
        entityType: 'DATABASE',
        entityId: 'BACKUP',
        action: 'EXPORTAR_RESPALDO',
        newValue: `Formato ${parsed.data.format.toUpperCase()} — ${requested.length} tablas (${Object.values(rowCounts).reduce((a, b) => a + b, 0)} registros)`,
        performedBy: req.appUser!.id,
        performedByEmail: req.appUser!.email,
      });

      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

      if (parsed.data.format === 'csv') {
        const flatRows: string[][] = [];
        for (const [tableName, rows] of Object.entries(data)) {
          for (const row of rows) {
            flatRows.push([tableName, String(row.id ?? ''), JSON.stringify(row)]);
          }
        }
        const csvContent = toCsv(['tabla', 'id', 'registro_json'], flatRows);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="respaldo-ietgm-${stamp}.csv"`);
        res.send(`\uFEFF${csvContent}`);
        return;
      }

      const payload = {
        institution: 'Institución Educativa Técnica Gabriela Mistral — Melgar, Tolima',
        exportedAt: new Date().toISOString(),
        exportedBy: req.appUser!.email,
        sensitiveFieldsRedacted: ['users.passwordHash', 'password_reset_tokens.codeHash', 'user_sessions.tokenHash'],
        rowCounts,
        data,
      };
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="respaldo-ietgm-${stamp}.json"`);
      res.send(JSON.stringify(payload, null, 2));
    } catch (err) {
      sendError(res, 500, 'No se pudo generar el respaldo de la base de datos.', err);
    }
  }
);

// ---------- SELECTIVE OR FULL RESET (RECTOR ONLY, PASSWORD + PHRASE REQUIRED) ----------
maintenanceRouter.post(
  '/admin/database/reset',
  requireAuth,
  requireRoles('RECTOR'),
  async (req: AuthRequest, res) => {
    const schema = z.object({
      mode: z.enum(['ALL', 'CUSTOM']),
      selectedTables: z.array(z.string()).optional().default([]),
      confirmationText: z.string().trim(),
      rectorPassword: z.string().min(1),
      preserveCurrentRector: z.boolean().optional().default(true),
      exportedFirst: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return sendError(res, 400, 'Completa todos los campos requeridos para confirmar el reinicio.');
    }
    if (parsed.data.confirmationText !== 'REINICIAR') {
      return sendError(res, 400, 'Debes escribir exactamente la palabra REINICIAR para confirmar.');
    }

    try {
      // Re-verify active Rector password on the server before destructive action
      const [rector] = await db
        .select({ id: users.id, email: users.email, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, req.appUser!.id))
        .limit(1);
      if (!rector || !verifyPassword(parsed.data.rectorPassword, rector.passwordHash)) {
        return sendError(res, 403, 'La contraseña del Rector es incorrecta. No se realizó ningún cambio.');
      }

      const baseKeys =
        parsed.data.mode === 'ALL'
          ? DELETE_ORDER
          : parsed.data.selectedTables.filter((k) => TABLE_MAP.has(k));

      if (baseKeys.length === 0) {
        return sendError(res, 400, 'Selecciona al menos una tabla válida para reiniciar.');
      }

      const tablesToClear =
        parsed.data.mode === 'ALL' ? DELETE_ORDER : expandWithDependents(baseKeys);

      const deletedCounts: Record<string, number> = {};

      await db.transaction(async (tx) => {
        for (const key of tablesToClear) {
          const meta = TABLE_MAP.get(key)!;
          if (key === 'question_bank' && !tablesToClear.includes('quiz_answers')) {
            await tx.update(quizAnswers).set({ questionId: null });
          }
          if (key === 'dba_catalog' && !tablesToClear.includes('question_bank')) {
            await tx.update(questionBank).set({ dbaId: null });
          }
          if (key === 'campuses') {
            if (!tablesToClear.includes('external_averages')) {
              await tx.update(externalAverages).set({ campusId: null });
            }
            if (!tablesToClear.includes('users')) {
              await tx.update(users).set({ campusId: null });
            }
          }
          if (key === 'courses' && !tablesToClear.includes('users')) {
            await tx.update(users).set({ assignedCourseId: null });
          }
          if (key === 'grades' && !tablesToClear.includes('users')) {
            await tx.update(users).set({ assignedGradeId: null });
          }
          if (key === 'grading_models') {
            if (!tablesToClear.includes('grades')) {
              await tx.update(grades).set({ gradingModelId: null });
            }
            if (!tablesToClear.includes('courses')) {
              await tx.update(courses).set({ gradingModelId: null });
            }
          }
          if (key === 'users') {
            if (!tablesToClear.includes('audit_logs')) {
              await tx.update(auditLogs).set({ performedBy: null });
            }
            if (!tablesToClear.includes('diagnostic_tests')) {
              await tx.update(diagnosticTests).set({ createdBy: null });
            }
            if (!tablesToClear.includes('external_averages')) {
              await tx.update(externalAverages).set({ studentUserId: null });
            }
            if (parsed.data.preserveCurrentRector) {
              const removed = await tx
                .delete(users)
                .where(ne(users.id, rector.id))
                .returning({ id: users.id });
              deletedCounts[key] = removed.length;
              continue;
            }
          }
          if (key === 'user_sessions' && parsed.data.preserveCurrentRector) {
            const removed = await tx
              .delete(userSessions)
              .where(ne(userSessions.userId, rector.id))
              .returning({ id: userSessions.id });
            deletedCounts[key] = removed.length;
            continue;
          }
          const [before] = await tx.select({ count: sql<number>`count(*)::int` }).from(meta.table);
          await tx.delete(meta.table);
          deletedCounts[key] = Number(before?.count ?? 0);
        }
      });

      const totalDeleted = Object.values(deletedCounts).reduce((a, b) => a + b, 0);

      // Leave an immutable audit record of the reset event
      await logAudit({
        entityType: 'DATABASE',
        entityId: parsed.data.mode,
        action: parsed.data.mode === 'ALL' ? 'REINICIO_TOTAL' : 'REINICIO_PARCIAL',
        newValue: `${totalDeleted} registros eliminados en ${tablesToClear.length} tablas (respaldo previo: ${parsed.data.exportedFirst ? 'Sí' : 'No'})`,
        reason: `Tablas: ${tablesToClear.join(', ')}`,
        performedBy: rector.id,
        performedByEmail: rector.email,
      });

      res.json({
        ok: true,
        mode: parsed.data.mode,
        tablesCleared: tablesToClear,
        deletedCounts,
        totalDeleted,
        preservedCurrentRector: parsed.data.preserveCurrentRector,
      });
    } catch (err) {
      sendError(res, 500, 'Ocurrió un error al reiniciar la base de datos. No se aplicaron cambios parciales.', err);
    }
  }
);
