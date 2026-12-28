import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  autoEvalRubrics,
  campuses,
  coevalIndicators,
  coevalRecords,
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
  institutions,
  periods,
  proceduralActivities,
  proceduralScores,
  questionBank,
  subjects,
  teacherAssignments,
  users,
} from '../db/schema.ts';
import { selectBalancedQuestionsByArea } from '../shared/stats.ts';
import { INITIAL_ADMIN_EMAIL } from '../middleware/auth.ts';

export async function runSeedIfNeeded(): Promise<{ seeded: boolean; message: string }> {
  const existing = await db.select({ id: institutions.id }).from(institutions).limit(1);
  if (existing.length > 0) {
    await ensureNewModulesSeeded();
    return { seeded: false, message: 'Los datos institucionales ya están inicializados.' };
  }

  // 1. Institution
  const [inst] = await db
    .insert(institutions)
    .values({
      name: 'Institución Educativa Técnica Gabriela Mistral',
      daneCode: '173449000031',
      nit: '809.009.531-5',
      city: 'Melgar',
      department: 'Tolima',
      rectorName: 'Alfredo Delgado Jiménez',
      updatedBy: 'seed',
    })
    .returning();

  // 2. Campuses
  const [sedePrincipal, sedeTecnica] = await db
    .insert(campuses)
    .values([
      {
        institutionId: inst.id,
        name: 'Sede Principal',
        address: 'Calle 14 No. 24-01, Barrio La Colina, Melgar',
        updatedBy: 'seed',
      },
      {
        institutionId: inst.id,
        name: 'Sede Talleres Técnicos',
        address: 'Barrio La Colina, Melgar, Tolima',
        updatedBy: 'seed',
      },
    ])
    .returning();

  // 3. Grading Models
  const [modelStandard, modelTech] = await db
    .insert(gradingModels)
    .values([
      {
        institutionId: inst.id,
        name: 'Estándar SIEE 70/30 (Decreto 1290)',
        description: 'Modelo institucional base: 70% procedimental y 30% actitudinal (auto, hetero y coevaluación equitativas).',
        scaleMin: 1.0,
        scaleMax: 5.0,
        passThreshold: 3.0,
        roundDecimals: 1,
        roundMode: 'ROUND',
        proceduralWeight: 70,
        attitudinalWeight: 30,
        autoWeight: 33.33,
        heteroWeight: 33.33,
        coWeight: 33.34,
        heteroStartValue: 5.0,
        heteroMinFloor: 1.0,
        autoAdjustmentMode: 'CAP_BY_HETERO',
        autoHeteroAlpha: 0.6,
        trafficGreenDelta: 0.0,
        trafficYellowDelta: -0.2,
        trafficRedDelta: -0.5,
        isDefault: true,
        updatedBy: 'seed',
      },
      {
        institutionId: inst.id,
        name: 'Modelo Técnico Taller 75/25',
        description: 'Mayor énfasis procedimental para especialidades técnicas con tope de autoevaluación ponderado.',
        scaleMin: 1.0,
        scaleMax: 5.0,
        passThreshold: 3.2,
        roundDecimals: 1,
        roundMode: 'ROUND',
        proceduralWeight: 75,
        attitudinalWeight: 25,
        autoWeight: 25,
        heteroWeight: 45,
        coWeight: 30,
        heteroStartValue: 5.0,
        heteroMinFloor: 1.5,
        autoAdjustmentMode: 'WEIGHTED_AVG',
        autoHeteroAlpha: 0.65,
        trafficGreenDelta: 0.1,
        trafficYellowDelta: -0.2,
        trafficRedDelta: -0.6,
        isDefault: false,
        updatedBy: 'seed',
      },
    ])
    .returning();

  // 4. Grades
  const [grade6, grade7, grade8] = await db
    .insert(grades)
    .values([
      { institutionId: inst.id, code: '6', name: 'Sexto', levelOrder: 6, gradingModelId: modelStandard.id, updatedBy: 'seed' },
      { institutionId: inst.id, code: '7', name: 'Séptimo', levelOrder: 7, gradingModelId: modelStandard.id, updatedBy: 'seed' },
      { institutionId: inst.id, code: '8', name: 'Octavo', levelOrder: 8, gradingModelId: modelTech.id, updatedBy: 'seed' },
    ])
    .returning();

  // 5. Courses (nomenclature: grade + course number)
  const [c703, c704, c705, c803] = await db
    .insert(courses)
    .values([
      { campusId: sedePrincipal.id, gradeId: grade7.id, code: '703', name: '703 — Séptimo Mañana', shift: 'Mañana', academicYear: 2026, capacity: 35, gradingModelId: modelStandard.id, updatedBy: 'seed' },
      { campusId: sedePrincipal.id, gradeId: grade7.id, code: '704', name: '704 — Séptimo Mañana', shift: 'Mañana', academicYear: 2026, capacity: 35, gradingModelId: modelStandard.id, updatedBy: 'seed' },
      { campusId: sedePrincipal.id, gradeId: grade7.id, code: '705', name: '705 — Séptimo Tarde', shift: 'Tarde', academicYear: 2026, capacity: 32, gradingModelId: modelStandard.id, updatedBy: 'seed' },
      { campusId: sedeTecnica.id, gradeId: grade8.id, code: '803', name: '803 — Octavo Técnico', shift: 'Mañana', academicYear: 2026, capacity: 30, gradingModelId: modelTech.id, updatedBy: 'seed' },
    ])
    .returning();

  // Keep reference to grade6 used cleanly
  void grade6;

  // 6. Periods (3 per year)
  const [p1, p2, p3] = await db
    .insert(periods)
    .values([
      {
        institutionId: inst.id,
        academicYear: 2026,
        periodNumber: 1,
        name: 'Primer Periodo',
        startDate: '2026-01-26',
        endDate: '2026-04-24',
        weightPercent: 33.33,
        isClosed: false,
        updatedBy: 'seed',
      },
      {
        institutionId: inst.id,
        academicYear: 2026,
        periodNumber: 2,
        name: 'Segundo Periodo',
        startDate: '2026-04-27',
        endDate: '2026-08-14',
        weightPercent: 33.33,
        isClosed: false,
        updatedBy: 'seed',
      },
      {
        institutionId: inst.id,
        academicYear: 2026,
        periodNumber: 3,
        name: 'Tercer Periodo',
        startDate: '2026-08-17',
        endDate: '2026-11-27',
        weightPercent: 33.34,
        isClosed: false,
        updatedBy: 'seed',
      },
    ])
    .returning();
  void p2;
  void p3;

  // 7. Subjects
  const [subjMat, subjLen, subjNat, subjTec] = await db
    .insert(subjects)
    .values([
      { institutionId: inst.id, code: 'MAT', name: 'Matemáticas', area: 'Matemáticas', description: 'Pensamiento numérico, variacional, geométrico y aleatorio.', updatedBy: 'seed' },
      { institutionId: inst.id, code: 'LEN', name: 'Lenguaje', area: 'Lenguaje', description: 'Comprensión e interpretación textual, producción escrita y ética de la comunicación.', updatedBy: 'seed' },
      { institutionId: inst.id, code: 'NAT', name: 'Ciencias Naturales', area: 'Ciencias Naturales', description: 'Entorno vivo, físico y ciencia-tecnología-sociedad.', updatedBy: 'seed' },
      { institutionId: inst.id, code: 'TEC', name: 'Tecnología e Informática', area: 'Tecnología', description: 'Resolución de problemas técnicos, algoritmos y diseño.', updatedBy: 'seed' },
    ])
    .returning();
  void subjTec;

  // 8. Users (Admin + Teachers + Students)
  await db
    .insert(users)
    .values({
      uid: `pending-admin-${INITIAL_ADMIN_EMAIL}`,
      email: INITIAL_ADMIN_EMAIL,
      fullName: 'Administrador Institucional',
      documentNumber: '1052398001',
      role: 'RECTOR',
      specialty: 'Gestión Académica SIEE',
      updatedBy: 'seed',
    })
    .onConflictDoNothing();

  const [adminRow] = await db.select().from(users).where(eq(users.email, INITIAL_ADMIN_EMAIL)).limit(1);

  const [docMat, docLen] = await db
    .insert(users)
    .values([
      {
        uid: 'seed-docente-mat',
        email: 'carlos.ramirez@gabrielamistral.edu.co',
        fullName: 'Carlos Andrés Ramírez',
        documentNumber: '74182910',
        role: 'DOCENTE',
        specialty: 'Lic. Matemáticas',
        updatedBy: 'seed',
      },
      {
        uid: 'seed-docente-len',
        email: 'laura.mendoza@gabrielamistral.edu.co',
        fullName: 'Laura Sofía Mendoza',
        documentNumber: '1057592341',
        role: 'DOCENTE',
        specialty: 'Lic. Humanidades y Lengua Castellana',
        updatedBy: 'seed',
      },
    ])
    .returning();

  const studentSeeds = [
    // 703
    { uid: 'seed-est-01', email: 'valeria.gomez@est.gabrielamistral.edu.co', fullName: 'Valeria Gómez Paredes', doc: '1057610101', courseId: c703.id },
    { uid: 'seed-est-02', email: 'santiago.torres@est.gabrielamistral.edu.co', fullName: 'Santiago Torres Cárdenas', doc: '1057610102', courseId: c703.id },
    { uid: 'seed-est-03', email: 'camila.herrera@est.gabrielamistral.edu.co', fullName: 'Camila Herrera Daza', doc: '1057610103', courseId: c703.id },
    { uid: 'seed-est-04', email: 'mateo.rodriguez@est.gabrielamistral.edu.co', fullName: 'Mateo Rodríguez Niño', doc: '1057610104', courseId: c703.id },
    { uid: 'seed-est-05', email: 'luciana.perez@est.gabrielamistral.edu.co', fullName: 'Luciana Pérez Salamanca', doc: '1057610105', courseId: c703.id },
    // 704
    { uid: 'seed-est-06', email: 'daniel.suarez@est.gabrielamistral.edu.co', fullName: 'Daniel Felipe Suárez', doc: '1057610201', courseId: c704.id },
    { uid: 'seed-est-07', email: 'mariana.castro@est.gabrielamistral.edu.co', fullName: 'Mariana Castro León', doc: '1057610202', courseId: c704.id },
    { uid: 'seed-est-08', email: 'nicolas.diaz@est.gabrielamistral.edu.co', fullName: 'Nicolás Díaz Bohórquez', doc: '1057610203', courseId: c704.id },
    { uid: 'seed-est-09', email: 'isabella.vega@est.gabrielamistral.edu.co', fullName: 'Isabella Vega Moreno', doc: '1057610204', courseId: c704.id },
    // 705
    { uid: 'seed-est-10', email: 'sebastian.ruiz@est.gabrielamistral.edu.co', fullName: 'Sebastián Ruiz Avila', doc: '1057610301', courseId: c705.id },
    { uid: 'seed-est-11', email: 'salome.ortiz@est.gabrielamistral.edu.co', fullName: 'Salomé Ortiz Pineda', doc: '1057610302', courseId: c705.id },
    // 803
    { uid: 'seed-est-12', email: 'juan.pacheco@est.gabrielamistral.edu.co', fullName: 'Juan David Pacheco', doc: '1057610401', courseId: c803.id },
  ];

  const insertedStudents = await db
    .insert(users)
    .values(
      studentSeeds.map((s) => ({
        uid: s.uid,
        email: s.email,
        fullName: s.fullName,
        documentNumber: s.doc,
        role: 'ESTUDIANTE',
        updatedBy: 'seed',
      }))
    )
    .returning();

  await db.insert(enrollments).values(
    insertedStudents.map((stu, idx) => ({
      studentUserId: stu.id,
      courseId: studentSeeds[idx].courseId,
      academicYear: 2026,
      status: 'ACTIVA',
      enrolledAt: '2026-01-20',
      updatedBy: 'seed',
    }))
  );

  // 9. Teacher Assignments
  const [asgMat703, asgMat704, asgLen703, asgNat704] = await db
    .insert(teacherAssignments)
    .values([
      { teacherUserId: docMat.id, subjectId: subjMat.id, courseId: c703.id, academicYear: 2026, autoEvalEnabledP1: true, updatedBy: 'seed' },
      { teacherUserId: docMat.id, subjectId: subjMat.id, courseId: c704.id, academicYear: 2026, autoEvalEnabledP1: true, updatedBy: 'seed' },
      { teacherUserId: docLen.id, subjectId: subjLen.id, courseId: c703.id, academicYear: 2026, autoEvalEnabledP1: true, updatedBy: 'seed' },
      { teacherUserId: docMat.id, subjectId: subjNat.id, courseId: c704.id, academicYear: 2026, autoEvalEnabledP1: false, updatedBy: 'seed' },
    ])
    .returning();
  void asgNat704;

  // 10. Heteroevaluación Causes
  const causes = await db
    .insert(heteroCauses)
    .values([
      { institutionId: inst.id, code: 'TAR', name: 'Llegada tarde', description: 'Ingreso posterior al inicio de clase sin excusa.', defaultDiscount: 0.15, isSystem: true, updatedBy: 'seed' },
      { institutionId: inst.id, code: 'LLA', name: 'Llamado de atención', description: 'Interrupción reiterada o desacato en el aula.', defaultDiscount: 0.25, isSystem: true, updatedBy: 'seed' },
      { institutionId: inst.id, code: 'CEL', name: 'Uso del celular en clase', description: 'Uso no autorizado de dispositivos móviles.', defaultDiscount: 0.30, isSystem: true, updatedBy: 'seed' },
      { institutionId: inst.id, code: 'COP', name: 'Copia en evaluación', description: 'Intento o ejecución de copia en actividad evaluativa.', defaultDiscount: 0.80, isSystem: true, updatedBy: 'seed' },
      { institutionId: inst.id, code: 'PLA', name: 'Plagio académico', description: 'Presentación de trabajo ajeno como propio sin citación.', defaultDiscount: 1.00, isSystem: true, updatedBy: 'seed' },
      { institutionId: inst.id, code: 'MAT_INC', name: 'Falta de materiales de clase', description: 'No traer guía, cuaderno o instrumentos solicitados.', defaultDiscount: 0.10, isSystem: false, updatedBy: 'seed' },
    ])
    .returning();

  // 11. Environmental Criteria
  const envCriteria = await db
    .insert(environmentalCriteria)
    .values([
      { institutionId: inst.id, name: 'Aseo del piso y entorno', description: 'Ausencia de papeles, envolturas o derrames.', updatedBy: 'seed' },
      { institutionId: inst.id, name: 'Orden de pupitres', description: 'Alineación correcta al inicio y cierre de clase.', updatedBy: 'seed' },
      { institutionId: inst.id, name: 'Clasificación de residuos', description: 'Uso adecuado de canecas de reciclaje y ordinarios.', updatedBy: 'seed' },
      { institutionId: inst.id, name: 'Cuidado de tablero y equipos', description: 'Tablero limpio y equipos apagados correctamente.', updatedBy: 'seed' },
    ])
    .returning();

  // 12. Procedural Activities & Scores (703 & 704 MAT + 703 LEN)
  const [act1, act2, act3, act4] = await db
    .insert(proceduralActivities)
    .values([
      { assignmentId: asgMat703.id, periodId: p1.id, name: 'Taller 1: Números enteros y recta numérica', activityType: 'TALLER', dueDate: '2026-02-12', weightPercent: 30, observations: 'Resolución guiada en parejas.', updatedBy: 'seed' },
      { assignmentId: asgMat703.id, periodId: p1.id, name: 'Evaluación escrita: Operaciones con enteros', activityType: 'EVALUACION', dueDate: '2026-02-28', weightPercent: 45, observations: 'Prueba individual con calculadora deshabilitada.', updatedBy: 'seed' },
      { assignmentId: asgMat703.id, periodId: p1.id, name: 'Quiz en línea: Razones y proporciones', activityType: 'QUIZ', dueDate: '2026-03-14', weightPercent: 25, observations: 'Diagnóstico rápido de conceptos.', updatedBy: 'seed' },
      { assignmentId: asgMat704.id, periodId: p1.id, name: 'Taller 1: Enteros y plano cartesiano', activityType: 'TALLER', dueDate: '2026-02-14', weightPercent: 50, updatedBy: 'seed' },
    ])
    .returning();

  const [act5] = await db
    .insert(proceduralActivities)
    .values([
      { assignmentId: asgMat704.id, periodId: p1.id, name: 'Evaluación escrita: Proporcionalidad', activityType: 'EVALUACION', dueDate: '2026-03-03', weightPercent: 50, updatedBy: 'seed' },
      { assignmentId: asgLen703.id, periodId: p1.id, name: 'Análisis literario: Texto narrativo', activityType: 'TALLER', dueDate: '2026-02-20', weightPercent: 100, updatedBy: 'seed' },
    ])
    .returning();

  const s703 = insertedStudents.slice(0, 5);
  const s704 = insertedStudents.slice(5, 9);

  const scorePairs: Array<[number, number, number]> = [
    // act1 (703 MAT Taller)
    [act1.id, s703[0].id, 4.7], [act1.id, s703[1].id, 3.6], [act1.id, s703[2].id, 4.2], [act1.id, s703[3].id, 2.7], [act1.id, s703[4].id, 4.9],
    // act2 (703 MAT Eval)
    [act2.id, s703[0].id, 4.5], [act2.id, s703[1].id, 3.1], [act2.id, s703[2].id, 3.9], [act2.id, s703[3].id, 2.4], [act2.id, s703[4].id, 4.8],
    // act3 (703 MAT Quiz)
    [act3.id, s703[0].id, 4.8], [act3.id, s703[1].id, 3.8], [act3.id, s703[2].id, 4.0], [act3.id, s703[3].id, 3.0], [act3.id, s703[4].id, 4.6],
    // act4 (704 MAT Taller)
    [act4.id, s704[0].id, 3.9], [act4.id, s704[1].id, 4.4], [act4.id, s704[2].id, 2.8], [act4.id, s704[3].id, 4.1],
    // act5 (704 MAT Eval)
    [act5.id, s704[0].id, 4.2], [act5.id, s704[1].id, 4.6], [act5.id, s704[2].id, 2.6], [act5.id, s704[3].id, 3.8],
  ];

  await db.insert(proceduralScores).values(
    scorePairs.map(([activityId, studentUserId, score]) => ({
      activityId,
      studentUserId,
      score,
      updatedBy: 'seed',
    }))
  );

  // 13. Heteroevaluación events
  await db.insert(heteroEvents).values([
    { assignmentId: asgMat703.id, periodId: p1.id, studentUserId: s703[1].id, causeId: causes[0].id, eventDate: '2026-02-05', classTopic: 'Suma de enteros', discountApplied: 0.15, justification: 'Ingresó 12 minutos tarde.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, periodId: p1.id, studentUserId: s703[1].id, causeId: causes[2].id, eventDate: '2026-02-19', classTopic: 'Multiplicación de enteros', discountApplied: 0.30, justification: 'Uso de celular durante explicación.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, periodId: p1.id, studentUserId: s703[3].id, causeId: causes[1].id, eventDate: '2026-02-10', classTopic: 'Recta numérica', discountApplied: 0.25, justification: 'Interrupción reiterada en plenaria.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, periodId: p1.id, studentUserId: s703[3].id, causeId: causes[3].id, eventDate: '2026-02-28', classTopic: 'Evaluación escrita', discountApplied: 0.80, justification: 'Copia confirmada en punto 3.', createdBy: docMat.email },
    { assignmentId: asgMat704.id, periodId: p1.id, studentUserId: s704[2].id, causeId: causes[2].id, eventDate: '2026-02-22', classTopic: 'Plano cartesiano', discountApplied: 0.30, justification: 'Dispositivo móvil sin autorización.', createdBy: docMat.email },
  ]);

  // 14. Coeval Indicators & Records
  const coevalInds = await db
    .insert(coevalIndicators)
    .values([
      { assignmentId: asgMat703.id, name: 'Orden al inicio de la clase', description: 'Salón listo y en silencio al sonar el timbre.', weightPercent: 30, updatedBy: 'seed' },
      { assignmentId: asgMat703.id, name: 'Orden al final de la clase', description: 'Pupitres organizados y tablero limpio.', weightPercent: 30, updatedBy: 'seed' },
      { assignmentId: asgMat703.id, name: 'Disciplina general del salón', description: 'Respeto por el uso de la palabra y trabajo colaborativo.', weightPercent: 40, updatedBy: 'seed' },
      { assignmentId: asgMat704.id, name: 'Orden al inicio de la clase', description: 'Salón listo y en silencio.', weightPercent: 50, updatedBy: 'seed' },
      { assignmentId: asgMat704.id, name: 'Disciplina general del salón', description: 'Convivencia respetuosa en clase.', weightPercent: 50, updatedBy: 'seed' },
    ])
    .returning();

  await db.insert(coevalRecords).values([
    { assignmentId: asgMat703.id, periodId: p1.id, indicatorId: coevalInds[0].id, studentUserId: null, recordDate: '2026-02-18', classTopic: 'Números enteros', score: 4.3, observations: 'Buena disposición inicial.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, periodId: p1.id, indicatorId: coevalInds[1].id, studentUserId: null, recordDate: '2026-02-18', classTopic: 'Números enteros', score: 4.0, observations: 'Algunos pupitres desalineados.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, periodId: p1.id, indicatorId: coevalInds[2].id, studentUserId: null, recordDate: '2026-02-25', classTopic: 'Proporcionalidad', score: 4.2, observations: 'Participación ordenada.', createdBy: docMat.email },
    { assignmentId: asgMat704.id, periodId: p1.id, indicatorId: coevalInds[3].id, studentUserId: null, recordDate: '2026-02-20', classTopic: 'Plano cartesiano', score: 3.9, createdBy: docMat.email },
    { assignmentId: asgMat704.id, periodId: p1.id, indicatorId: coevalInds[4].id, studentUserId: null, recordDate: '2026-02-20', classTopic: 'Plano cartesiano', score: 3.7, createdBy: docMat.email },
  ]);

  // 15. Auto-eval Rubrics
  await db.insert(autoEvalRubrics).values([
    { assignmentId: asgMat703.id, criterion: 'Puntualidad y asistencia', description: 'Asisto a tiempo y cumplo con los horarios de clase.', weightPercent: 25, updatedBy: 'seed' },
    { assignmentId: asgMat703.id, criterion: 'Cumplimiento de deberes y talleres', description: 'Entrego tareas completas y en las fechas establecidas.', weightPercent: 25, updatedBy: 'seed' },
    { assignmentId: asgMat703.id, criterion: 'Respeto y convivencia en el aula', description: 'Mantengo trato respetuoso hacia docentes y compañeros.', weightPercent: 25, updatedBy: 'seed' },
    { assignmentId: asgMat703.id, criterion: 'Compromiso con mi aprendizaje', description: 'Participo, pregunto y preparo mis evaluaciones con honestidad.', weightPercent: 25, updatedBy: 'seed' },
    { assignmentId: asgMat704.id, criterion: 'Puntualidad y respeto', description: 'Cumplo las normas de convivencia del aula.', weightPercent: 50, updatedBy: 'seed' },
    { assignmentId: asgMat704.id, criterion: 'Responsabilidad académica', description: 'Cumplo talleres y actividades propuestas.', weightPercent: 50, updatedBy: 'seed' },
  ]);

  // 16. Environmental Traffic Light Logs
  await db.insert(environmentalLogs).values([
    { assignmentId: asgMat703.id, courseId: c703.id, periodId: p1.id, criterionId: envCriteria[0].id, logDate: '2026-02-12', classTopic: 'Enteros', status: 'VERDE', coevalImpact: 0.0, observations: 'Salón completamente limpio.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, courseId: c703.id, periodId: p1.id, criterionId: envCriteria[1].id, logDate: '2026-02-19', classTopic: 'Multiplicación', status: 'AMARILLO', coevalImpact: -0.2, observations: 'Filas laterales desordenadas al iniciar.', createdBy: docMat.email },
    { assignmentId: asgMat703.id, courseId: c703.id, periodId: p1.id, criterionId: envCriteria[2].id, logDate: '2026-02-26', classTopic: 'Proporciones', status: 'VERDE', coevalImpact: 0.0, observations: 'Residuos bien separados.', createdBy: docMat.email },
    { assignmentId: asgMat704.id, courseId: c704.id, periodId: p1.id, criterionId: envCriteria[0].id, logDate: '2026-02-20', classTopic: 'Plano cartesiano', status: 'ROJO', coevalImpact: -0.5, observations: 'Envolturas en el piso al inicio de la jornada.', createdBy: docMat.email },
  ]);

  // 17. DBA Catalog (MEN Colombia - Grado 7)
  const dbas = await db
    .insert(dbaCatalog)
    .values([
      { gradeCode: '7', area: 'Matemáticas', dbaCode: 'DBA-MAT-7-01', competency: 'Resolución de problemas', component: 'Numérico-variacional', statement: 'Comprende y resuelve problemas que involucran los números racionales con las operaciones suma, resta, multiplicación, división, potenciación y radicación.' },
      { gradeCode: '7', area: 'Matemáticas', dbaCode: 'DBA-MAT-7-02', competency: 'Razonamiento', component: 'Numérico-variacional', statement: 'Describe y utiliza diferentes algoritmos convencionales y no convencionales al realizar operaciones con números enteros y racionales.' },
      { gradeCode: '7', area: 'Matemáticas', dbaCode: 'DBA-MAT-7-03', competency: 'Comunicación', component: 'Geométrico-métrico', statement: 'Utiliza escalas apropiadas para representar e interpretar planos, mapas y maquetas con diferentes unidades.' },
      { gradeCode: '7', area: 'Matemáticas', dbaCode: 'DBA-MAT-7-08', competency: 'Razonamiento', component: 'Aleatorio', statement: 'Plantea preguntas para realizar estudios estadísticos en los que representa información mediante histogramas, polígonos de frecuencia y gráficos.' },
      { gradeCode: '7', area: 'Lenguaje', dbaCode: 'DBA-LEN-7-06', competency: 'Comprensión lectora', component: 'Semántico', statement: 'Interpreta textos informativos, expositivos, narrativos, líricos, argumentativos y descriptivos, y da cuenta de sus características formales y no formales.' },
      { gradeCode: '7', area: 'Ciencias Naturales', dbaCode: 'DBA-NAT-7-03', competency: 'Indagación', component: 'Entorno vivo', statement: 'Comprende que en las cadenas y redes tróficas existen flujos de materia y energía, y los relaciona con procesos de nutrición, fotosíntesis y respiración celular.' },
    ])
    .returning();

  // 18. Question Bank (10 questions aligned to DBA)
  const questions = await db
    .insert(questionBank)
    .values([
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[0].id, competency: 'Resolución de problemas', component: 'Numérico-variacional', difficulty: 'BASICO',
        prompt: 'En un cuarto frío de un laboratorio escolar en Melgar, la temperatura inicial era de -4 °C. Si al abrir la cámara aumentó 11 °C, ¿cuál fue la temperatura final?',
        optionA: '7 °C', optionB: '15 °C', optionC: '-7 °C', optionD: '6 °C', correctOption: 'A',
        explanation: 'Al sumar 11 °C a -4 °C se obtiene -4 + 11 = 7 °C.', timeLimitSeconds: 25, points: 100, updatedBy: 'seed',
      },
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[0].id, competency: 'Resolución de problemas', component: 'Numérico-variacional', difficulty: 'MEDIO',
        prompt: 'Una cooperativa escolar vende 3/4 de un lote de cuadernos en la mañana y 1/8 en la tarde. ¿Qué fracción del lote queda sin vender?',
        optionA: '1/2', optionB: '1/8', optionC: '3/8', optionD: '1/4', correctOption: 'B',
        explanation: '3/4 equivale a 6/8; 6/8 + 1/8 = 7/8 vendidos. Resta 1 - 7/8 = 1/8.', timeLimitSeconds: 30, points: 150, updatedBy: 'seed',
      },
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[1].id, competency: 'Razonamiento', component: 'Numérico-variacional', difficulty: 'MEDIO',
        prompt: 'Si el producto de dos números enteros es negativo y uno de ellos es -6, ¿qué afirmación sobre el otro número es necesariamente verdadera?',
        optionA: 'Debe ser negativo', optionB: 'Debe ser cero', optionC: 'Debe ser positivo', optionD: 'Debe ser menor que -6', correctOption: 'C',
        explanation: 'Por ley de signos, para que (-6) × x sea negativo, x debe ser mayor que cero (positivo).', timeLimitSeconds: 25, points: 120, updatedBy: 'seed',
      },
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[1].id, competency: 'Razonamiento', component: 'Numérico-variacional', difficulty: 'AVANZADO',
        prompt: 'Un tanque pierde 2,5 litros de agua cada hora. Después de 4 horas se agregan 18 litros. ¿Cuál es la variación total en el volumen del tanque?',
        optionA: '+8 litros', optionB: '-10 litros', optionC: '+10 litros', optionD: '+28 litros', correctOption: 'A',
        explanation: 'Pérdida: -2,5 × 4 = -10 L. Adición: +18 L. Variación neta: -10 + 18 = +8 L.', timeLimitSeconds: 35, points: 200, updatedBy: 'seed',
      },
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[2].id, competency: 'Comunicación', component: 'Geométrico-métrico', difficulty: 'MEDIO',
        prompt: 'En un plano arquitectónico a escala 1:100, un salón técnico mide 6 cm de largo. ¿Cuál es su longitud real en metros?',
        optionA: '0,6 m', optionB: '6 m', optionC: '60 m', optionD: '600 m', correctOption: 'B',
        explanation: '6 cm × 100 = 600 cm = 6 metros reales.', timeLimitSeconds: 30, points: 150, updatedBy: 'seed',
      },
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[3].id, competency: 'Razonamiento', component: 'Aleatorio', difficulty: 'BASICO',
        prompt: 'Las notas de un estudiante en 4 talleres fueron: 3.0, 4.0, 4.0 y 5.0. ¿Cuál es la mediana de sus notas?',
        optionA: '3.5', optionB: '4.0', optionC: '4.5', optionD: '3.8', correctOption: 'B',
        explanation: 'Ordenadas: 3.0, 4.0, 4.0, 5.0. El promedio de los dos valores centrales es (4.0+4.0)/2 = 4.0.', timeLimitSeconds: 25, points: 100, updatedBy: 'seed',
      },
      {
        subjectId: subjMat.id, gradeCode: '7', dbaId: dbas[3].id, competency: 'Razonamiento', component: 'Aleatorio', difficulty: 'MEDIO',
        prompt: 'Si en un curso de 40 estudiantes el 25% obtuvo desempeño Superior, ¿cuántos estudiantes alcanzaron ese nivel?',
        optionA: '8', optionB: '10', optionC: '12', optionD: '15', correctOption: 'B',
        explanation: 'El 25% equivale a la cuarta parte: 40 ÷ 4 = 10 estudiantes.', timeLimitSeconds: 20, points: 100, updatedBy: 'seed',
      },
      {
        subjectId: subjLen.id, gradeCode: '7', dbaId: dbas[4].id, competency: 'Comprensión lectora', component: 'Semántico', difficulty: 'BASICO',
        prompt: '¿Cuál es el propósito principal de un texto expositivo?',
        optionA: 'Narrar hechos fantásticos', optionB: 'Convencer con emociones', optionC: 'Informar y explicar un tema con objetividad', optionD: 'Expresar sentimientos en verso', correctOption: 'C',
        explanation: 'El texto expositivo presenta información clara y objetiva sobre un tema.', timeLimitSeconds: 25, points: 100, updatedBy: 'seed',
      },
      {
        subjectId: subjNat.id, gradeCode: '7', dbaId: dbas[5].id, competency: 'Indagación', component: 'Entorno vivo', difficulty: 'MEDIO',
        prompt: 'En una cadena trófica del ecosistema seco tropical del Tolima, los árboles nativos cumplen principalmente el rol de:',
        optionA: 'Consumidores secundarios', optionB: 'Productores', optionC: 'Descomponedores', optionD: 'Depredadores', correctOption: 'B',
        explanation: 'Las plantas fotosintéticas transforman energía solar en biomasa: son organismos productores.', timeLimitSeconds: 25, points: 120, updatedBy: 'seed',
      },
    ])
    .returning();

  // 19. Seed Diagnostic Attempts so DBA Weakness Dashboard is immediately informative
  const matQuestions = questions.filter((q) => q.subjectId === subjMat.id);
  const diagProfiles: Array<{ stuIdx: number; courseId: number; answers: Array<'A' | 'B' | 'C' | 'D'> }> = [
    { stuIdx: 0, courseId: c703.id, answers: ['A', 'B', 'C', 'A', 'B', 'B', 'B'] },
    { stuIdx: 1, courseId: c703.id, answers: ['A', 'C', 'C', 'B', 'C', 'B', 'A'] },
    { stuIdx: 2, courseId: c703.id, answers: ['A', 'B', 'A', 'B', 'B', 'B', 'B'] },
    { stuIdx: 3, courseId: c703.id, answers: ['B', 'C', 'A', 'B', 'A', 'A', 'A'] },
    { stuIdx: 4, courseId: c703.id, answers: ['A', 'B', 'C', 'A', 'B', 'B', 'B'] },
    { stuIdx: 5, courseId: c704.id, answers: ['A', 'C', 'C', 'A', 'C', 'B', 'B'] },
    { stuIdx: 6, courseId: c704.id, answers: ['A', 'B', 'C', 'B', 'B', 'B', 'B'] },
    { stuIdx: 7, courseId: c704.id, answers: ['C', 'D', 'A', 'B', 'C', 'A', 'A'] },
  ];

  for (const prof of diagProfiles) {
    const stu = insertedStudents[prof.stuIdx];
    const correctCount = matQuestions.reduce(
      (acc, q, idx) => acc + (prof.answers[idx] === q.correctOption ? 1 : 0),
      0
    );
    const scoreScaled = Math.round((1 + (correctCount / matQuestions.length) * 4) * 10) / 10;
    const [attempt] = await db
      .insert(diagnosticAttempts)
      .values({
        studentUserId: stu.id,
        subjectId: subjMat.id,
        courseId: prof.courseId,
        periodId: p1.id,
        totalQuestions: matQuestions.length,
        correctCount,
        scoreScaled,
      })
      .returning();

    await db.insert(diagnosticAnswers).values(
      matQuestions.map((q, idx) => ({
        attemptId: attempt.id,
        questionId: q.id,
        selectedOption: prof.answers[idx],
        isCorrect: prof.answers[idx] === q.correctOption,
      }))
    );
  }

  // 20. Initial Audit Log
  await db.insert(auditLogs).values({
    entityType: 'INSTITUTION',
    entityId: String(inst.id),
    action: 'SEED_INICIAL',
    newValue: 'Configuración institucional inicial Decreto 1290 (70/30), grados 6-8, cursos 703/704/705/803 y catálogo DBA.',
    reason: 'Inicialización de datos base para I.E.T. Gabriela Mistral',
    performedBy: adminRow?.id ?? null,
    performedByEmail: 'system',
  });

  await ensureNewModulesSeeded();
  return { seeded: true, message: 'Datos institucionales inicializados correctamente.' };
}

export async function ensureNewModulesSeeded(): Promise<void> {
  const [sedePrincipal] = await db.select().from(campuses).orderBy(campuses.id).limit(1);
  const [grade7] = await db.select().from(grades).where(eq(grades.code, '7')).limit(1);
  const [p1] = await db.select().from(periods).orderBy(periods.periodNumber).limit(1);
  if (!sedePrincipal || !grade7 || !p1) return;

  // Ensure a seeded Coordinador exists for Sede Principal (password left null — claim/reset via Rector or recovery)
  const existingCoord = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'COORDINADOR'))
    .limit(1);
  if (existingCoord.length === 0) {
    await db
      .insert(users)
      .values({
        uid: 'seed-coordinador-principal',
        email: 'coordinacion.principal@gabrielamistral.edu.co',
        firstName: 'Marta',
        lastName: 'Lucía Fernández',
        fullName: 'Marta Lucía Fernández',
        documentNumber: '52890123',
        role: 'COORDINADOR',
        specialty: 'Coordinación Académica — Sede Principal',
        campusId: sedePrincipal.id,
        shift: 'Mañana',
        mustChangePassword: true,
        updatedBy: 'seed',
      })
      .onConflictDoNothing();
  }

  // Ensure at least one balanced diagnostic test exists (NO principal area)
  const existingTests = await db.select({ id: diagnosticTests.id }).from(diagnosticTests).limit(1);
  if (existingTests.length === 0) {
    const bankRows = await db
      .select({ id: questionBank.id, area: questionBank.area, subjectId: questionBank.subjectId })
      .from(questionBank)
      .where(eq(questionBank.active, true));
    if (bankRows.length > 0) {
      const normalized = bankRows.map((q) => ({
        id: q.id,
        area: q.area || 'Matemáticas',
      }));
      const picked = selectBalancedQuestionsByArea(normalized, Math.min(6, normalized.length));
      const [createdTest] = await db
        .insert(diagnosticTests)
        .values({
          title: 'Diagnóstico Integral Grado 7 — Periodo 1',
          gradeId: grade7.id,
          campusId: null,
          shift: null,
          targetCourseIdsJson: '[]',
          periodId: p1.id,
          totalQuestions: picked.selected.length,
          questionIdsJson: JSON.stringify(picked.selected.map((q) => q.id)),
          areaDistributionJson: JSON.stringify(picked.distribution),
          status: 'ACTIVA',
        })
        .returning();
      // Link existing orphan diagnostic attempts to this test so history & reports show cleanly
      if (createdTest) {
        const orphanAttempts = await db.select({ id: diagnosticAttempts.id, testId: diagnosticAttempts.testId }).from(diagnosticAttempts);
        for (const a of orphanAttempts) {
          if (a.testId === null) {
            await db.update(diagnosticAttempts).set({ testId: createdTest.id }).where(eq(diagnosticAttempts.id, a.id));
          }
        }
      }
    }
  }

  // Ensure sample external averages exist for comparison charts
  const existingExt = await db.select({ id: externalAverages.id }).from(externalAverages).limit(1);
  if (existingExt.length === 0) {
    await db.insert(externalAverages).values([
      {
        label: 'Simulacro Saber Departamental Tolima',
        scopeType: 'GRADO',
        gradeCode: '7',
        area: 'GLOBAL',
        averageScore: 3.4,
        scaleMax: 5.0,
        examDate: '2026-02-15',
        notes: 'Referencia departamental grado 7°.',
        createdBy: 'seed',
      },
      {
        label: 'Evaluación Externa Red Académica',
        scopeType: 'CURSO',
        gradeCode: '7',
        courseCode: '703',
        campusId: sedePrincipal.id,
        area: 'GLOBAL',
        averageScore: 3.7,
        scaleMax: 5.0,
        examDate: '2026-02-20',
        notes: 'Comparativo simulacro externo curso 703.',
        createdBy: 'seed',
      },
      {
        label: 'Evaluación Externa Red Académica',
        scopeType: 'CURSO',
        gradeCode: '7',
        courseCode: '704',
        campusId: sedePrincipal.id,
        area: 'GLOBAL',
        averageScore: 3.2,
        scaleMax: 5.0,
        examDate: '2026-02-20',
        notes: 'Comparativo simulacro externo curso 704.',
        createdBy: 'seed',
      },
      {
        label: 'Referente Nacional MEN',
        scopeType: 'JORNADA',
        gradeCode: '7',
        shift: 'Mañana',
        area: 'GLOBAL',
        averageScore: 3.5,
        scaleMax: 5.0,
        examDate: '2026-01-30',
        notes: 'Promedio histórico jornada mañana.',
        createdBy: 'seed',
      },
    ]);
  }
}
