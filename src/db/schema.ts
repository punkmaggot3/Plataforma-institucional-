import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. Users & RBAC (Documento + Clave con hash scrypt + Cargo)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  firstName: text('first_name').notNull().default(''),
  lastName: text('last_name').notNull().default(''),
  fullName: text('full_name').notNull(),
  documentNumber: text('document_number').notNull().default(''),
  role: text('role').notNull().default('ESTUDIANTE'), // 'ESTUDIANTE' | 'DOCENTE' | 'COORDINADOR' | 'RECTOR' | 'ADMIN'
  passwordHash: text('password_hash'), // format: scrypt$saltHex$hashHex (never plaintext)
  campusId: integer('campus_id'), // Sede asignada (Coordinador, Docente, Estudiante)
  shift: text('shift').notNull().default('Mañana'), // Jornada: 'Mañana' | 'Tarde' | 'Noche' | 'Única'
  assignedCourseId: integer('assigned_course_id'), // Dirección de curso opcional para Docente
  assignedGradeId: integer('assigned_grade_id'), // Legado sincronizado con el grado del curso asignado
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  specialty: text('specialty').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const userSessions = pgTable('user_sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id)
    .notNull(),
  tokenHash: text('token_hash').notNull().unique(), // SHA-256 of opaque Bearer token
  expiresAt: timestamp('expires_at').notNull(),
  revokedAt: timestamp('revoked_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id)
    .notNull(),
  codeHash: text('code_hash').notNull(), // SHA-256 of recovery code
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  requestedByIp: text('requested_by_ip').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 2. Academic Structure (CRUD + logical delete)
export const institutions = pgTable('institutions', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  daneCode: text('dane_code').notNull().unique(),
  nit: text('nit').notNull().default(''),
  city: text('city').notNull(),
  department: text('department').notNull(),
  rectorName: text('rector_name').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const campuses = pgTable('campuses', {
  id: serial('id').primaryKey(),
  institutionId: integer('institution_id')
    .references(() => institutions.id)
    .notNull(),
  name: text('name').notNull(),
  address: text('address').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

// 3. Configurable Grading Models (Decreto 1290 / SIEE)
export const gradingModels = pgTable('grading_models', {
  id: serial('id').primaryKey(),
  institutionId: integer('institution_id')
    .references(() => institutions.id)
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  scaleMin: doublePrecision('scale_min').notNull().default(1.0),
  scaleMax: doublePrecision('scale_max').notNull().default(5.0),
  passThreshold: doublePrecision('pass_threshold').notNull().default(3.0),
  roundDecimals: integer('round_decimals').notNull().default(1),
  roundMode: text('round_mode').notNull().default('ROUND'), // 'ROUND' | 'TRUNCATE' | 'CEIL_HALF'
  proceduralWeight: doublePrecision('procedural_weight').notNull().default(70),
  attitudinalWeight: doublePrecision('attitudinal_weight').notNull().default(30),
  autoWeight: doublePrecision('auto_weight').notNull().default(33.33),
  heteroWeight: doublePrecision('hetero_weight').notNull().default(33.33),
  coWeight: doublePrecision('co_weight').notNull().default(33.34),
  heteroStartValue: doublePrecision('hetero_start_value').notNull().default(5.0),
  heteroMinFloor: doublePrecision('hetero_min_floor').notNull().default(1.0),
  autoAdjustmentMode: text('auto_adjustment_mode').notNull().default('CAP_BY_HETERO'), // 'WEIGHTED_AVG' | 'CAP_BY_HETERO' | 'MIN_WITH_HETERO'
  autoHeteroAlpha: doublePrecision('auto_hetero_alpha').notNull().default(0.6), // weight of raw auto in WEIGHTED_AVG
  trafficGreenDelta: doublePrecision('traffic_green_delta').notNull().default(0.0),
  trafficYellowDelta: doublePrecision('traffic_yellow_delta').notNull().default(-0.2),
  trafficRedDelta: doublePrecision('traffic_red_delta').notNull().default(-0.5),
  isDefault: boolean('is_default').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const grades = pgTable('grades', {
  id: serial('id').primaryKey(),
  institutionId: integer('institution_id')
    .references(() => institutions.id)
    .notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  levelOrder: integer('level_order').notNull().default(1),
  gradingModelId: integer('grading_model_id').references(() => gradingModels.id),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const courses = pgTable('courses', {
  id: serial('id').primaryKey(),
  campusId: integer('campus_id')
    .references(() => campuses.id)
    .notNull(),
  gradeId: integer('grade_id')
    .references(() => grades.id)
    .notNull(),
  code: text('code').notNull(), // ej. 703, 704, 705
  name: text('name').notNull(),
  shift: text('shift').notNull().default('Mañana'),
  academicYear: integer('academic_year').notNull().default(2026),
  capacity: integer('capacity').notNull().default(35),
  gradingModelId: integer('grading_model_id').references(() => gradingModels.id),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const periods = pgTable(
  'periods',
  {
    id: serial('id').primaryKey(),
    institutionId: integer('institution_id')
      .references(() => institutions.id)
      .notNull(),
    academicYear: integer('academic_year').notNull().default(2026),
    periodNumber: integer('period_number').notNull(), // 1, 2, 3
    name: text('name').notNull(),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    weightPercent: doublePrecision('weight_percent').notNull().default(33.33),
    isClosed: boolean('is_closed').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    updatedBy: text('updated_by').notNull().default('system'),
  },
  (t) => [uniqueIndex('uq_period_inst_year_num').on(t.institutionId, t.academicYear, t.periodNumber)]
);

export const subjects = pgTable('subjects', {
  id: serial('id').primaryKey(),
  institutionId: integer('institution_id')
    .references(() => institutions.id)
    .notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  area: text('area').notNull(),
  description: text('description').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const teacherAssignments = pgTable('teacher_assignments', {
  id: serial('id').primaryKey(),
  teacherUserId: integer('teacher_user_id')
    .references(() => users.id)
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id)
    .notNull(),
  courseId: integer('course_id')
    .references(() => courses.id)
    .notNull(),
  academicYear: integer('academic_year').notNull().default(2026),
  autoEvalEnabledP1: boolean('auto_eval_enabled_p1').notNull().default(false),
  autoEvalEnabledP2: boolean('auto_eval_enabled_p2').notNull().default(false),
  autoEvalEnabledP3: boolean('auto_eval_enabled_p3').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const coordinatorAssignments = pgTable(
  'coordinator_assignments',
  {
    id: serial('id').primaryKey(),
    coordinatorUserId: integer('coordinator_user_id')
      .references(() => users.id)
      .notNull(),
    campusId: integer('campus_id')
      .references(() => campuses.id)
      .notNull(),
    shift: text('shift').notNull().default('Mañana'), // 'Mañana' | 'Tarde' | 'Noche' | 'Única' | 'Todas'
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    updatedBy: text('updated_by').notNull().default('system'),
  },
  (t) => [uniqueIndex('uq_coord_user_campus_shift').on(t.coordinatorUserId, t.campusId, t.shift)]
);

export const enrollments = pgTable('enrollments', {
  id: serial('id').primaryKey(),
  studentUserId: integer('student_user_id')
    .references(() => users.id)
    .notNull(),
  courseId: integer('course_id')
    .references(() => courses.id)
    .notNull(),
  academicYear: integer('academic_year').notNull().default(2026),
  status: text('status').notNull().default('ACTIVA'), // 'ACTIVA' | 'TRASLADADA' | 'PROMOVIDA' | 'RETIRADA'
  enrolledAt: text('enrolled_at').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

// 4. Procedural Grades
export const proceduralActivities = pgTable('procedural_activities', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  name: text('name').notNull(),
  activityType: text('activity_type').notNull().default('ACTIVIDAD'), // 'ACTIVIDAD' | 'EVALUACION' | 'TAREA' | 'QUIZ' | 'TALLER' | 'DIAGNOSTICO'
  dueDate: text('due_date').notNull(),
  weightPercent: doublePrecision('weight_percent').notNull().default(20),
  observations: text('observations').notNull().default(''),
  sourceQuizSessionId: integer('source_quiz_session_id'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const proceduralScores = pgTable(
  'procedural_scores',
  {
    id: serial('id').primaryKey(),
    activityId: integer('activity_id')
      .references(() => proceduralActivities.id)
      .notNull(),
    studentUserId: integer('student_user_id')
      .references(() => users.id)
      .notNull(),
    score: doublePrecision('score').notNull(),
    observations: text('observations').notNull().default(''),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    updatedBy: text('updated_by').notNull().default('system'),
  },
  (t) => [uniqueIndex('uq_proc_score_act_stu').on(t.activityId, t.studentUserId)]
);

// 5. Heteroevaluación
export const heteroCauses = pgTable('hetero_causes', {
  id: serial('id').primaryKey(),
  institutionId: integer('institution_id')
    .references(() => institutions.id)
    .notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  defaultDiscount: doublePrecision('default_discount').notNull().default(0.2),
  isSystem: boolean('is_system').notNull().default(false),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const heteroEvents = pgTable('hetero_events', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  studentUserId: integer('student_user_id')
    .references(() => users.id)
    .notNull(),
  causeId: integer('cause_id').references(() => heteroCauses.id),
  eventDate: text('event_date').notNull(),
  classTopic: text('class_topic').notNull().default(''),
  discountApplied: doublePrecision('discount_applied').notNull(),
  isManualAdjustment: boolean('is_manual_adjustment').notNull().default(false),
  justification: text('justification').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  createdBy: text('created_by').notNull().default('system'),
});

// 6. Coevaluación (group + individual records)
export const coevalIndicators = pgTable('coeval_indicators', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  weightPercent: doublePrecision('weight_percent').notNull().default(33.33),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const coevalRecords = pgTable('coeval_records', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  indicatorId: integer('indicator_id')
    .references(() => coevalIndicators.id)
    .notNull(),
  studentUserId: integer('student_user_id').references(() => users.id), // null => aplica a todo el curso
  recordDate: text('record_date').notNull(),
  classTopic: text('class_topic').notNull().default(''),
  score: doublePrecision('score').notNull(),
  observations: text('observations').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  createdBy: text('created_by').notNull().default('system'),
});

// 7. Autoevaluación (once per period per assignment)
export const autoEvalRubrics = pgTable('auto_eval_rubrics', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  criterion: text('criterion').notNull(),
  description: text('description').notNull().default(''),
  weightPercent: doublePrecision('weight_percent').notNull().default(25),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const autoEvalSubmissions = pgTable(
  'auto_eval_submissions',
  {
    id: serial('id').primaryKey(),
    assignmentId: integer('assignment_id')
      .references(() => teacherAssignments.id)
      .notNull(),
    periodId: integer('period_id')
      .references(() => periods.id)
      .notNull(),
    studentUserId: integer('student_user_id')
      .references(() => users.id)
      .notNull(),
    rawAverage: doublePrecision('raw_average').notNull(),
    heteroAtSubmission: doublePrecision('hetero_at_submission').notNull(),
    adjustedScore: doublePrecision('adjusted_score').notNull(),
    studentReflection: text('student_reflection').notNull().default(''),
    submittedAt: timestamp('submitted_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_autoeval_once_per_period').on(t.assignmentId, t.periodId, t.studentUserId)]
);

export const autoEvalResponses = pgTable('auto_eval_responses', {
  id: serial('id').primaryKey(),
  submissionId: integer('submission_id')
    .references(() => autoEvalSubmissions.id)
    .notNull(),
  rubricId: integer('rubric_id')
    .references(() => autoEvalRubrics.id)
    .notNull(),
  score: doublePrecision('score').notNull(),
});

// 8. Semáforo Ambiental
export const environmentalCriteria = pgTable('environmental_criteria', {
  id: serial('id').primaryKey(),
  institutionId: integer('institution_id')
    .references(() => institutions.id)
    .notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const environmentalLogs = pgTable('environmental_logs', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  courseId: integer('course_id')
    .references(() => courses.id)
    .notNull(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  criterionId: integer('criterion_id')
    .references(() => environmentalCriteria.id)
    .notNull(),
  logDate: text('log_date').notNull(),
  classTopic: text('class_topic').notNull().default(''),
  status: text('status').notNull(), // 'VERDE' | 'AMARILLO' | 'ROJO'
  coevalImpact: doublePrecision('coeval_impact').notNull().default(0),
  observations: text('observations').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  createdBy: text('created_by').notNull().default('system'),
});

// 9. Banco de Preguntas DBA & Competencias (MEN Colombia)
export const dbaCatalog = pgTable('dba_catalog', {
  id: serial('id').primaryKey(),
  gradeCode: text('grade_code').notNull(),
  area: text('area').notNull(),
  dbaCode: text('dba_code').notNull().unique(),
  competency: text('competency').notNull(),
  component: text('component').notNull(),
  statement: text('statement').notNull(),
  active: boolean('active').notNull().default(true),
});

// Estímulos / Contextos compartidos modelo ICFES 1+3 (texto + imágenes vinculados a varias preguntas)
export const questionContexts = pgTable('question_contexts', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  gradeCode: text('grade_code').notNull(),
  area: text('area').notNull().default(''),
  bodyText: text('body_text').notNull().default(''),
  imagesJson: text('images_json').notNull().default('[]'), // JSON array of { id, dataUrl, caption }
  createdBy: integer('created_by').references(() => users.id),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const questionBank = pgTable('question_bank', {
  id: serial('id').primaryKey(),
  subjectId: integer('subject_id')
    .references(() => subjects.id)
    .notNull(),
  gradeCode: text('grade_code').notNull(), // 1. grado
  area: text('area').notNull().default(''), // 2. área
  dbaId: integer('dba_id').references(() => dbaCatalog.id),
  dbaText: text('dba_text').notNull().default(''), // 3. DBA
  competency: text('competency').notNull(), // 4. competencia
  component: text('component').notNull(), // 5. componente o eje
  level: text('level').notNull().default(''), // 6. nivel (opcional)
  evidence: text('evidence').notNull().default(''), // 7. evidencia
  context: text('context').notNull().default(''), // 8. contexto
  contextGroupId: integer('context_group_id').references(() => questionContexts.id), // Estímulo ICFES 1+3 opcional
  imageDataUrl: text('image_data_url').notNull().default(''), // Imagen opcional de la pregunta
  difficulty: text('difficulty').notNull().default('MEDIO'), // 'BASICO' | 'MEDIO' | 'AVANZADO'
  prompt: text('prompt').notNull(), // 9. pregunta
  optionA: text('option_a').notNull(), // 10. opción A
  optionB: text('option_b').notNull(), // 11. opción B
  optionC: text('option_c').notNull(), // 12. opción C
  optionD: text('option_d').notNull(), // 13. opción D
  correctOption: text('correct_option').notNull(), // 14. respuesta correcta ('A' | 'B' | 'C' | 'D')
  explanation: text('explanation').notNull().default(''),
  timeLimitSeconds: integer('time_limit_seconds').notNull().default(30),
  points: integer('points').notNull().default(100),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

// Pruebas diagnósticas aleatorias sin "área principal"
export const diagnosticTests = pgTable('diagnostic_tests', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  gradeId: integer('grade_id')
    .references(() => grades.id)
    .notNull(),
  campusId: integer('campus_id').references(() => campuses.id),
  shift: text('shift'), // null => todas las jornadas
  targetCourseIdsJson: text('target_course_ids_json').notNull().default('[]'),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  totalQuestions: integer('total_questions').notNull(),
  durationMinutes: integer('duration_minutes').notNull().default(60),
  examType: text('exam_type').notNull().default('ICFES'),
  questionIdsJson: text('question_ids_json').notNull(), // orden aleatorio generado automáticamente
  areaDistributionJson: text('area_distribution_json').notNull().default('{}'),
  status: text('status').notNull().default('ACTIVA'), // 'ACTIVA' | 'CERRADA'
  createdBy: integer('created_by').references(() => users.id),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const diagnosticAttempts = pgTable('diagnostic_attempts', {
  id: serial('id').primaryKey(),
  testId: integer('test_id').references(() => diagnosticTests.id),
  studentUserId: integer('student_user_id')
    .references(() => users.id)
    .notNull(),
  subjectId: integer('subject_id')
    .references(() => subjects.id)
    .notNull(),
  courseId: integer('course_id')
    .references(() => courses.id)
    .notNull(),
  campusId: integer('campus_id').references(() => campuses.id),
  shift: text('shift').notNull().default('Mañana'),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  totalQuestions: integer('total_questions').notNull(),
  correctCount: integer('correct_count').notNull(),
  scoreScaled: doublePrecision('score_scaled').notNull(),
  status: text('status').notNull().default('FINALIZADA'), // 'EN_PROGRESO' | 'FINALIZADA' | 'EXPIRADA'
  startedAt: timestamp('started_at').defaultNow().notNull(),
  expiresAt: timestamp('expires_at'),
  questionOrderJson: text('question_order_json').notNull().default('[]'),
  savedAnswersJson: text('saved_answers_json').notNull().default('{}'),
  icfesGlobalScore: integer('icfes_global_score'),
  icfesAreaScoresJson: text('icfes_area_scores_json').notNull().default('[]'),
  improvementPlanJson: text('improvement_plan_json').notNull().default('[]'),
  submittedAt: timestamp('submitted_at').defaultNow().notNull(),
});

// Promedios externos para comparación institucional
export const externalAverages = pgTable('external_averages', {
  id: serial('id').primaryKey(),
  label: text('label').notNull(), // ej. 'Evaluar para Avanzar 2025'
  scopeType: text('scope_type').notNull(), // 'GRADO' | 'CURSO' | 'SEDE' | 'JORNADA' | 'ESTUDIANTE'
  gradeCode: text('grade_code'),
  courseCode: text('course_code'),
  campusId: integer('campus_id').references(() => campuses.id),
  shift: text('shift'),
  studentUserId: integer('student_user_id').references(() => users.id),
  area: text('area').notNull().default('GLOBAL'),
  averageScore: doublePrecision('average_score').notNull(),
  scaleMax: doublePrecision('scale_max').notNull().default(5.0),
  examDate: text('exam_date').notNull(),
  notes: text('notes').notNull().default(''),
  createdBy: text('created_by').notNull().default('system'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const diagnosticAnswers = pgTable('diagnostic_answers', {
  id: serial('id').primaryKey(),
  attemptId: integer('attempt_id')
    .references(() => diagnosticAttempts.id)
    .notNull(),
  questionId: integer('question_id')
    .references(() => questionBank.id)
    .notNull(),
  selectedOption: text('selected_option').notNull(),
  isCorrect: boolean('is_correct').notNull(),
});

// 10. Real-Time Kahoot-style Quiz
export const quizSessions = pgTable('quiz_sessions', {
  id: serial('id').primaryKey(),
  roomCode: text('room_code').notNull().unique(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  title: text('title').notNull(),
  hostUserId: integer('host_user_id')
    .references(() => users.id)
    .notNull(),
  status: text('status').notNull().default('LOBBY'), // 'LOBBY' | 'QUESTION' | 'REVEAL' | 'FINISHED'
  currentQuestionIndex: integer('current_question_index').notNull().default(-1),
  questionStartedAt: timestamp('question_started_at'),
  questionIdsJson: text('question_ids_json').notNull(),
  questionsSnapshotJson: text('questions_snapshot_json').notNull().default('[]'),
  defaultTimeLimitSeconds: integer('default_time_limit_seconds').notNull().default(25),
  maxScore: doublePrecision('max_score').notNull().default(5.0),
  pointsPerQuestion: doublePrecision('points_per_question').notNull().default(1.0),
  pushedActivityId: integer('pushed_activity_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  finishedAt: timestamp('finished_at'),
});

export const quizParticipants = pgTable(
  'quiz_participants',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => quizSessions.id)
      .notNull(),
    studentUserId: integer('student_user_id').references(() => users.id),
    displayName: text('display_name').notNull(),
    totalScore: integer('total_score').notNull().default(0),
    correctCount: integer('correct_count').notNull().default(0),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_quiz_participant_user').on(t.sessionId, t.studentUserId)]
);

export const quizAnswers = pgTable(
  'quiz_answers',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => quizSessions.id)
      .notNull(),
    participantId: integer('participant_id')
      .references(() => quizParticipants.id)
      .notNull(),
    questionId: integer('question_id').references(() => questionBank.id),
    questionIndex: integer('question_index').notNull().default(0),
    selectedOption: text('selected_option').notNull(),
    isCorrect: boolean('is_correct').notNull(),
    responseMs: integer('response_ms').notNull().default(0),
    pointsAwarded: integer('points_awarded').notNull().default(0),
    answeredAt: timestamp('answered_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_quiz_answer_slot').on(t.sessionId, t.participantId, t.questionIndex)]
);

// 11. Traslados y Promoción
export const transfers = pgTable('transfers', {
  id: serial('id').primaryKey(),
  studentUserId: integer('student_user_id')
    .references(() => users.id)
    .notNull(),
  transferType: text('transfer_type').notNull(), // 'TRASLADO_CURSO' | 'PROMOCION_GRADO'
  fromCourseId: integer('from_course_id')
    .references(() => courses.id)
    .notNull(),
  toCourseId: integer('to_course_id')
    .references(() => courses.id)
    .notNull(),
  academicYear: integer('academic_year').notNull().default(2026),
  reason: text('reason').notNull(),
  snapshotJson: text('snapshot_json').notNull(),
  performedBy: integer('performed_by')
    .references(() => users.id)
    .notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 12. Historial y Bitácora Inmutable
export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  studentUserId: integer('student_user_id'),
  courseId: integer('course_id'),
  action: text('action').notNull(),
  previousValue: text('previous_value').notNull().default(''),
  newValue: text('new_value').notNull().default(''),
  reason: text('reason').notNull().default(''),
  performedBy: integer('performed_by').references(() => users.id),
  performedByEmail: text('performed_by_email').notNull().default('system'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 13. Notificaciones Institucionales (ej. cambios de nota justificados por Rectoría)
export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  recipientUserId: integer('recipient_user_id')
    .references(() => users.id)
    .notNull(),
  recipientRole: text('recipient_role').notNull().default(''), // 'DOCENTE' | 'COORDINADOR'
  type: text('type').notNull().default('RECTOR_GRADE_CHANGE'), // 'RECTOR_GRADE_CHANGE' | 'RECTOR_ACTIVITY_DELETE'
  title: text('title').notNull(),
  message: text('message').notNull(),
  justification: text('justification').notNull().default(''),
  previousScore: text('previous_score').notNull().default(''),
  newScore: text('new_score').notNull().default(''),
  studentUserId: integer('student_user_id'),
  studentName: text('student_name').notNull().default(''),
  courseId: integer('course_id'),
  courseCode: text('course_code').notNull().default(''),
  subjectId: integer('subject_id'),
  subjectName: text('subject_name').notNull().default(''),
  assignmentId: integer('assignment_id'),
  periodId: integer('period_id'),
  activityId: integer('activity_id'),
  activityName: text('activity_name').notNull().default(''),
  performedByUserId: integer('performed_by_user_id').references(() => users.id),
  performedByName: text('performed_by_name').notNull().default(''),
  performedByEmail: text('performed_by_email').notNull().default('system'),
  isRead: boolean('is_read').notNull().default(false),
  readAt: timestamp('read_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 14. Planes de Mejoramiento (Plazos, Planes PDF/Editor, Seguimiento < 3.0 y Confirmación Estudiantil)
export const improvementDeadlines = pgTable('improvement_deadlines', {
  id: serial('id').primaryKey(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  campusId: integer('campus_id').references(() => campuses.id), // null => toda la institución
  shift: text('shift').notNull().default('Todas'), // 'Mañana' | 'Tarde' | 'Noche' | 'Única' | 'Todas'
  title: text('title').notNull(),
  openDate: text('open_date').notNull(),
  dueDate: text('due_date').notNull(),
  guidelines: text('guidelines').notNull().default(''),
  createdBy: integer('created_by').references(() => users.id),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const improvementPlans = pgTable('improvement_plans', {
  id: serial('id').primaryKey(),
  assignmentId: integer('assignment_id')
    .references(() => teacherAssignments.id)
    .notNull(),
  periodId: integer('period_id')
    .references(() => periods.id)
    .notNull(),
  deadlineId: integer('deadline_id').references(() => improvementDeadlines.id),
  title: text('title').notNull(),
  mode: text('mode').notNull().default('EDITOR'), // 'PDF' | 'EDITOR'
  pdfDataUrl: text('pdf_data_url').notNull().default(''),
  pdfFilename: text('pdf_filename').notNull().default(''),
  contentBlocksJson: text('content_blocks_json').notNull().default('[]'),
  teacherGuidelines: text('teacher_guidelines').notNull().default(''),
  evaluationCriteria: text('evaluation_criteria').notNull().default(''),
  createdBy: integer('created_by').references(() => users.id),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
});

export const improvementRecords = pgTable(
  'improvement_records',
  {
    id: serial('id').primaryKey(),
    planId: integer('plan_id')
      .references(() => improvementPlans.id)
      .notNull(),
    studentUserId: integer('student_user_id')
      .references(() => users.id)
      .notNull(),
    originalPeriodGrade: doublePrecision('original_period_grade').notNull(),
    finalScore: doublePrecision('final_score'),
    observations: text('observations').notNull().default(''),
    momentsJson: text('moments_json').notNull().default('[]'), // [{ label, date, note }]
    evaluationDescription: text('evaluation_description').notNull().default(''),
    evaluationFileName: text('evaluation_file_name').notNull().default(''),
    evaluationFileDataUrl: text('evaluation_file_data_url').notNull().default(''),
    gradedBy: integer('graded_by').references(() => users.id),
    gradedAt: timestamp('graded_at'),
    studentConfirmation: text('student_confirmation').notNull().default('PENDIENTE'), // 'PENDIENTE' | 'CONFIRMADA' | 'OBJETADA'
    studentComment: text('student_comment').notNull().default(''),
    confirmedAt: timestamp('confirmed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_improvement_plan_student').on(t.planId, t.studentUserId)]
);
