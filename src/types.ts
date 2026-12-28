import type { GradingModelConfig, UserRole } from './shared/grading.ts';

export interface CoordinatorScope {
  id: number;
  campusId: number;
  shift: string;
}

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  documentNumber: string;
  role: UserRole;
  specialty: string;
  campusId: number | null;
  shift: string;
  assignedCourseId: number | null;
  assignedGradeId: number | null;
  coordinatorScopes?: CoordinatorScope[];
  mustChangePassword?: boolean;
  active: boolean;
}

export interface AcademicBootstrap {
  institutions: Array<{
    id: number;
    name: string;
    daneCode: string;
    nit: string;
    city: string;
    department: string;
    rectorName: string;
    active: boolean;
  }>;
  campuses: Array<{
    id: number;
    institutionId: number;
    name: string;
    address: string;
    active: boolean;
  }>;
  gradingModels: Array<
    GradingModelConfig & {
      id: number;
      institutionId: number;
      name: string;
      description: string;
      isDefault: boolean;
      active: boolean;
    }
  >;
  grades: Array<{
    id: number;
    institutionId: number;
    code: string;
    name: string;
    levelOrder: number;
    gradingModelId: number | null;
    active: boolean;
  }>;
  courses: Array<{
    id: number;
    campusId: number;
    gradeId: number;
    code: string;
    name: string;
    shift: string;
    academicYear: number;
    capacity: number;
    gradingModelId: number | null;
    active: boolean;
  }>;
  periods: Array<{
    id: number;
    institutionId: number;
    academicYear: number;
    periodNumber: number;
    name: string;
    startDate: string;
    endDate: string;
    weightPercent: number;
    isClosed: boolean;
    active: boolean;
  }>;
  subjects: Array<{
    id: number;
    institutionId: number;
    code: string;
    name: string;
    area: string;
    description: string;
    active: boolean;
  }>;
  users: AppUser[];
  teacherAssignments: Array<{
    id: number;
    teacherUserId: number;
    subjectId: number;
    courseId: number;
    academicYear: number;
    autoEvalEnabledP1: boolean;
    autoEvalEnabledP2: boolean;
    autoEvalEnabledP3: boolean;
    active: boolean;
  }>;
  coordinatorAssignments?: Array<{
    id: number;
    coordinatorUserId: number;
    campusId: number;
    shift: string;
    active: boolean;
  }>;
  enrollments: Array<{
    id: number;
    studentUserId: number;
    courseId: number;
    academicYear: number;
    status: string;
    enrolledAt: string;
    active: boolean;
  }>;
  heteroCauses: Array<{
    id: number;
    institutionId: number;
    code: string;
    name: string;
    description: string;
    defaultDiscount: number;
    isSystem: boolean;
    active: boolean;
  }>;
  environmentalCriteria: Array<{
    id: number;
    institutionId: number;
    name: string;
    description: string;
    active: boolean;
  }>;
  dbaCatalog: Array<{
    id: number;
    gradeCode: string;
    area: string;
    dbaCode: string;
    competency: string;
    component: string;
    statement: string;
    active: boolean;
  }>;
}

export interface AuditLogRow {
  id: number;
  entityType: string;
  entityId: string;
  studentUserId: number | null;
  courseId: number | null;
  action: string;
  previousValue: string;
  newValue: string;
  reason: string;
  performedByEmail: string;
  createdAt: string;
}

export interface NotificationRow {
  id: number;
  recipientUserId: number;
  recipientRole: string;
  recipientName?: string;
  type: string;
  title: string;
  message: string;
  justification: string;
  previousScore: string;
  newScore: string;
  studentUserId: number | null;
  studentName: string;
  courseId: number | null;
  courseCode: string;
  subjectId: number | null;
  subjectName: string;
  assignmentId: number | null;
  periodId: number | null;
  activityId: number | null;
  activityName: string;
  performedByUserId: number | null;
  performedByName: string;
  performedByEmail: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface WeaknessStat {
  name: string;
  detail: string;
  total: number;
  correct: number;
  accuracyPct: number;
  weaknessPct: number;
}

export interface DescriptiveStatsSummary {
  count: number;
  mean: number;
  median: number;
  mode: number[];
  stdDev: number;
  variance: number;
  min: number;
  max: number;
  range: number;
  q1: number;
  q3: number;
  iqr: number;
  distribution: Array<{
    level: 'Bajo' | 'Básico' | 'Alto' | 'Superior';
    rangeLabel: string;
    count: number;
    pct: number;
  }>;
}

export interface ExternalAverageRow {
  id: number;
  label: string;
  scopeType: 'GRADO' | 'CURSO' | 'SEDE' | 'JORNADA' | 'ESTUDIANTE' | string;
  gradeCode: string | null;
  courseCode: string | null;
  campusId: number | null;
  shift: string | null;
  studentUserId: number | null;
  area: string;
  averageScore: number;
  scaleMax: number;
  normalizedScore5: number;
  examDate: string;
  notes: string;
  createdBy: string;
}

export interface DiagnosticTestRow {
  id: number;
  title: string;
  gradeId: number;
  gradeCode?: string;
  gradeName?: string;
  campusId: number | null;
  campusName?: string | null;
  shift: string | null;
  targetCourseIds: number[];
  periodId: number;
  periodName?: string;
  totalQuestions: number;
  durationMinutes?: number;
  examType?: string;
  areaDistribution: Record<string, number>;
  status: string;
  attemptsCount?: number;
  alreadySubmitted?: boolean;
  myAttemptId?: number | null;
  myAttemptStatus?: string | null;
  myRemainingSeconds?: number | null;
  myScore?: number | null;
  myIcfesGlobalScore?: number | null;
  createdAt: string;
}

export interface DiagnosticAnalytics {
  totalAttempts: number;
  averageScore: number;
  stats: DescriptiveStatsSummary;
  byArea: WeaknessStat[];
  byCompetency: WeaknessStat[];
  byComponent: WeaknessStat[];
  byDba: WeaknessStat[];
  byLevel: WeaknessStat[];
  byEvidence: WeaknessStat[];
  byCourse: Array<{
    courseId: number;
    courseCode: string;
    gradeCode: string;
    campusId: number;
    campusName: string;
    shift: string;
    attempts: number;
    averageScore: number;
  }>;
  byGrade: Array<{ gradeCode: string; attempts: number; averageScore: number }>;
  byShift: Array<{ shift: string; attempts: number; averageScore: number }>;
  byCampus: Array<{ campusId: number; campusName: string; attempts: number; averageScore: number }>;
  byStudent: Array<{
    studentUserId: number;
    fullName: string;
    documentNumber: string;
    courseCode: string;
    shift: string;
    campusName: string;
    attempts: number;
    averageScore: number;
    lastAttemptAt: string;
  }>;
  testHistory: Array<{
    testId: number | null;
    title: string;
    date: string;
    attempts: number;
    averageScore: number;
    deltaVsPrevious: number | null;
  }>;
  externalComparisons: Array<{
    externalId: number;
    label: string;
    scopeType: string;
    scopeValue: string;
    area: string;
    examDate: string;
    externalScore5: number;
    internalScore5: number | null;
    gap: number | null;
  }>;
  recentAttempts: Array<{
    attemptId: number;
    testId: number | null;
    testTitle: string;
    studentName: string;
    courseCode: string;
    shift: string;
    campusName: string;
    correctCount: number;
    totalQuestions: number;
    scoreScaled: number;
    submittedAt: string;
  }>;
}

export interface QuestionContextImage {
  id: string;
  dataUrl: string;
  caption?: string;
}

export interface QuestionContextRow {
  id: number;
  title: string;
  gradeCode: string;
  area: string;
  bodyText: string;
  images: QuestionContextImage[];
  questionCount?: number;
  createdAt?: string;
}

export interface ImprovementDeadlineRow {
  id: number;
  periodId: number;
  periodName?: string;
  campusId: number | null;
  campusName?: string;
  shift: string;
  title: string;
  openDate: string;
  dueDate: string;
  guidelines: string;
  createdBy: number | null;
  createdByName?: string;
  active: boolean;
  isExpired?: boolean;
  createdAt: string;
}

export interface ImprovementRecordRow {
  id: number;
  planId: number;
  studentUserId: number;
  studentName?: string;
  documentNumber?: string;
  originalPeriodGrade: number;
  finalScore: number | null;
  observations: string;
  moments: Array<{ label: string; date: string; note?: string }>;
  evaluationDescription: string;
  evaluationFileName: string;
  evaluationFileDataUrl: string;
  gradedAt: string | null;
  studentConfirmation: 'PENDIENTE' | 'CONFIRMADA' | 'OBJETADA';
  studentComment: string;
  confirmedAt: string | null;
  updatedAt: string;
}

export interface ImprovementPlanRow {
  id: number;
  assignmentId: number;
  periodId: number;
  periodName?: string;
  deadlineId: number | null;
  deadlineTitle?: string | null;
  deadlineDueDate?: string | null;
  deadlineOpenDate?: string | null;
  courseId: number;
  courseCode: string;
  gradeCode: string;
  campusId: number;
  campusName: string;
  shift: string;
  subjectId: number;
  subjectName: string;
  subjectArea: string;
  teacherUserId: number;
  teacherName: string;
  title: string;
  mode: 'PDF' | 'EDITOR';
  pdfDataUrl: string;
  pdfFilename: string;
  contentBlocks: Array<{
    id: string;
    type: 'heading' | 'paragraph' | 'bullets' | 'numbered' | 'image';
    content?: string;
    items?: string[];
    imageDataUrl?: string;
    caption?: string;
  }>;
  teacherGuidelines: string;
  evaluationCriteria: string;
  eligibleCount: number;
  gradedCount: number;
  confirmedCount: number;
  objectedCount: number;
  records: ImprovementRecordRow[];
  myRecord?: ImprovementRecordRow | null;
  myPeriodGrade?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface EligibleStudentImprovementRow {
  studentId: number;
  fullName: string;
  documentNumber: string;
  email: string;
  finalGrade: number;
  performanceLevel: string;
  record: ImprovementRecordRow | null;
}
