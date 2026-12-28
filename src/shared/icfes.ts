import { fisherYatesShuffle } from './stats.ts';

export type IcfesAreaName =
  | 'Lectura Crítica'
  | 'Matemáticas'
  | 'Sociales y Ciudadanas'
  | 'Ciencias Naturales'
  | 'Inglés';

export const ICFES_FUNDAMENTAL_AREAS: ReadonlyArray<{
  name: IcfesAreaName;
  weight: number;
  aliases: string[];
  studyStrategies: string[];
}> = [
  {
    name: 'Lectura Crítica',
    weight: 3,
    aliases: ['lectura critica', 'lectura crítica', 'lenguaje', 'lengua castellana', 'espanol', 'español', 'castellano', 'comunicacion'],
    studyStrategies: [
      'Realizar lectura analítica identificando tesis, argumentos, intención del autor y tipo de texto.',
      'Practicar inferencias locales y globales subrayando conectores lógicos y marcadores discursivos.',
      'Resolver talleres de textos continuos y discontinuos (infografías, caricaturas, tablas).',
    ],
  },
  {
    name: 'Matemáticas',
    weight: 3,
    aliases: ['matematicas', 'matemáticas', 'algebra', 'álgebra', 'geometria', 'geometría', 'estadistica', 'estadística', 'calculo', 'cálculo', 'numerico'],
    studyStrategies: [
      'Reforzar la interpretación de gráficas, tablas de frecuencia y razones proporcionales.',
      'Practicar el paso del lenguaje verbal al lenguaje algebraico y la formulación de ecuaciones.',
      'Verificar cada procedimiento mediante estimación numérica y comprobación de unidades.',
    ],
  },
  {
    name: 'Sociales y Ciudadanas',
    weight: 3,
    aliases: ['sociales y ciudadanas', 'ciencias sociales', 'sociales', 'historia', 'geografia', 'geografía', 'ciudadanas', 'constitucion', 'ética', 'etica'],
    studyStrategies: [
      'Analizar problemas sociales desde múltiples perspectivas e identificar intereses de cada actor.',
      'Repasar mecanismos de participación ciudadana, derechos fundamentales y estructura del Estado.',
      'Contrastar fuentes históricas y contextos geográficos para explicar causas y consecuencias.',
    ],
  },
  {
    name: 'Ciencias Naturales',
    weight: 3,
    aliases: ['ciencias naturales', 'naturales', 'biologia', 'biología', 'fisica', 'física', 'quimica', 'química', 'ciencias', 'entorno vivo'],
    studyStrategies: [
      'Ejercitar la formulación de hipótesis, identificación de variables y lectura de experimentos.',
      'Relacionar modelos físicos, químicos y biológicos con fenómenos cotidianos y ambientales.',
      'Interpretar diagramas de flujo, ciclos ecológicos y gráficas de relación entre variables.',
    ],
  },
  {
    name: 'Inglés',
    weight: 1,
    aliases: ['ingles', 'inglés', 'english', 'lengua extranjera'],
    studyStrategies: [
      'Ampliar vocabulario funcional de avisos, conversaciones cotidianas y conectores básicos.',
      'Practicar comprensión literal e inferencial en textos cortos usando pistas del contexto.',
      'Reforzar estructuras gramaticales frecuentes (tiempos verbales, modales y preposiciones).',
    ],
  },
];

function stripAccents(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function mapToIcfesArea(rawArea: string): string {
  const clean = stripAccents(rawArea || '');
  if (!clean) return 'Lectura Crítica';
  for (const def of ICFES_FUNDAMENTAL_AREAS) {
    if (stripAccents(def.name) === clean) return def.name;
    if (def.aliases.some((alias) => clean.includes(stripAccents(alias)))) {
      return def.name;
    }
  }
  return rawArea.trim();
}

export function getIcfesWeight(area: string): number {
  const mapped = mapToIcfesArea(area);
  return ICFES_FUNDAMENTAL_AREAS.find((a) => a.name === mapped)?.weight ?? 3;
}

export interface IcfesLevelInfo {
  code: string;
  label: string;
  color: 'red' | 'amber' | 'blue' | 'emerald';
}

export function getIcfesAreaLevel(area: string, score100: number): IcfesLevelInfo {
  const mapped = mapToIcfesArea(area);
  if (mapped === 'Inglés') {
    if (score100 >= 85) return { code: 'B+', label: 'Intermedio Alto (B+)', color: 'emerald' };
    if (score100 >= 71) return { code: 'B1', label: 'Intermedio (B1)', color: 'emerald' };
    if (score100 >= 58) return { code: 'A2', label: 'Básico Alto (A2)', color: 'blue' };
    if (score100 >= 42) return { code: 'A1', label: 'Básico (A1)', color: 'amber' };
    return { code: 'A-', label: 'Pre-básico (A-)', color: 'red' };
  }
  if (score100 >= 71) return { code: 'Nivel 4', label: 'Avanzado', color: 'emerald' };
  if (score100 >= 51) return { code: 'Nivel 3', label: 'Satisfactorio', color: 'blue' };
  if (score100 >= 36) return { code: 'Nivel 2', label: 'Mínimo', color: 'amber' };
  return { code: 'Nivel 1', label: 'Insuficiente', color: 'red' };
}

export function getIcfesGlobalLevel(globalScore: number): IcfesLevelInfo {
  if (globalScore >= 360) return { code: 'Superior', label: 'Desempeño Superior (360–500)', color: 'emerald' };
  if (globalScore >= 300) return { code: 'Alto', label: 'Desempeño Alto (300–359)', color: 'blue' };
  if (globalScore >= 220) return { code: 'Básico', label: 'Desempeño Básico (220–299)', color: 'amber' };
  return { code: 'Bajo', label: 'Desempeño Bajo (0–219)', color: 'red' };
}

export interface IcfesAreaScore {
  area: string;
  correct: number;
  total: number;
  accuracyPct: number;
  score100: number;
  weight: number;
  levelCode: string;
  levelLabel: string;
  levelColor: 'red' | 'amber' | 'blue' | 'emerald';
}

export interface IcfesScoreSummary {
  globalScore: number; // 0..500
  globalLevel: IcfesLevelInfo;
  scoreScaled5: number; // 1.0..5.0 SIEE compatibility
  correctCount: number;
  totalQuestions: number;
  accuracyPct: number;
  areaScores: IcfesAreaScore[];
}

export function computeIcfesScores(
  items: Array<{ area: string; isCorrect: boolean }>
): IcfesScoreSummary {
  const totalQuestions = items.length;
  if (totalQuestions === 0) {
    return {
      globalScore: 0,
      globalLevel: getIcfesGlobalLevel(0),
      scoreScaled5: 1.0,
      correctCount: 0,
      totalQuestions: 0,
      accuracyPct: 0,
      areaScores: [],
    };
  }

  const map = new Map<string, { correct: number; total: number }>();
  let correctCount = 0;

  for (const item of items) {
    const area = mapToIcfesArea(item.area);
    const cur = map.get(area) ?? { correct: 0, total: 0 };
    cur.total += 1;
    if (item.isCorrect) {
      cur.correct += 1;
      correctCount += 1;
    }
    map.set(area, cur);
  }

  // Sort fundamental areas first in official ICFES order, then any extra area
  const order = new Map(ICFES_FUNDAMENTAL_AREAS.map((a, idx) => [a.name, idx]));
  const sortedAreas = Array.from(map.entries()).sort(([a], [b]) => {
    const oa = order.get(a as IcfesAreaName) ?? 99;
    const ob = order.get(b as IcfesAreaName) ?? 99;
    return oa - ob || a.localeCompare(b);
  });

  let weightedSum = 0;
  let totalWeight = 0;

  const areaScores: IcfesAreaScore[] = sortedAreas.map(([area, counts]) => {
    const score100 = Math.round((counts.correct / counts.total) * 100);
    const weight = getIcfesWeight(area);
    const lvl = getIcfesAreaLevel(area, score100);
    weightedSum += score100 * weight;
    totalWeight += weight;
    return {
      area,
      correct: counts.correct,
      total: counts.total,
      accuracyPct: score100,
      score100,
      weight,
      levelCode: lvl.code,
      levelLabel: lvl.label,
      levelColor: lvl.color,
    };
  });

  // Official ICFES Saber 11 scaling: 5 * weighted average (0..500)
  const globalScore = totalWeight > 0 ? Math.min(500, Math.max(0, Math.round(5 * (weightedSum / totalWeight)))) : 0;
  const accuracyPct = Math.round((correctCount / totalQuestions) * 100);
  const scoreScaled5 = Math.round((1 + (correctCount / totalQuestions) * 4) * 10) / 10;

  return {
    globalScore,
    globalLevel: getIcfesGlobalLevel(globalScore),
    scoreScaled5,
    correctCount,
    totalQuestions,
    accuracyPct,
    areaScores,
  };
}

/**
 * Selects questions equitably across the ICFES fundamental areas available for a grade.
 * If `adjustToEqualMultiple` is true and requestedTotal is not divisible by availableAreas,
 * rounds to the nearest achievable exact multiple so every area has the exact same count.
 */
export function selectIcfesBalancedQuestions<T extends { id: number; area: string }>(
  pool: T[],
  requestedTotal: number,
  options: { adjustToEqualMultiple?: boolean; rand?: () => number } = {}
): {
  selected: T[];
  distribution: Record<string, number>;
  availableAreas: string[];
  perAreaBase: number;
  adjustedTotal: number;
  isExactEqual: boolean;
} {
  const rand = options.rand ?? Math.random;
  const byArea = new Map<string, T[]>();

  for (const q of pool) {
    const icfesArea = mapToIcfesArea(q.area);
    const list = byArea.get(icfesArea) ?? [];
    list.push(q);
    byArea.set(icfesArea, list);
  }

  const order = new Map(ICFES_FUNDAMENTAL_AREAS.map((a, idx) => [a.name, idx]));
  const availableAreas = Array.from(byArea.keys()).sort((a, b) => {
    const oa = order.get(a as IcfesAreaName) ?? 99;
    const ob = order.get(b as IcfesAreaName) ?? 99;
    return oa - ob || a.localeCompare(b);
  });

  if (availableAreas.length === 0) {
    return {
      selected: [],
      distribution: {},
      availableAreas: [],
      perAreaBase: 0,
      adjustedTotal: 0,
      isExactEqual: true,
    };
  }

  for (const area of availableAreas) {
    byArea.set(area, fisherYatesShuffle(byArea.get(area)!, rand));
  }

  const numAreas = availableAreas.length;
  const minAreaSize = Math.min(...availableAreas.map((a) => byArea.get(a)!.length));
  let target = Math.min(Math.max(1, requestedTotal), pool.length);

  if (options.adjustToEqualMultiple && target >= numAreas) {
    const idealPerArea = Math.max(1, Math.round(target / numAreas));
    const clampedPerArea = Math.min(idealPerArea, minAreaSize);
    if (clampedPerArea >= 1) {
      target = clampedPerArea * numAreas;
    }
  }

  const picked: T[] = [];
  const distribution: Record<string, number> = {};
  const cursors = new Map<string, number>(availableAreas.map((a) => [a, 0]));
  const roundOrder = fisherYatesShuffle(availableAreas, rand);

  let progress = true;
  while (picked.length < target && progress) {
    progress = false;
    for (const area of roundOrder) {
      if (picked.length >= target) break;
      const list = byArea.get(area)!;
      const idx = cursors.get(area) ?? 0;
      if (idx < list.length) {
        picked.push(list[idx]);
        cursors.set(area, idx + 1);
        distribution[area] = (distribution[area] ?? 0) + 1;
        progress = true;
      }
    }
  }

  const counts = Object.values(distribution);
  const isExactEqual = counts.length > 0 && counts.every((c) => c === counts[0]);
  const perAreaBase = counts.length > 0 ? Math.min(...counts) : 0;

  // Keep consistent ordered keys in distribution
  const orderedDist: Record<string, number> = {};
  for (const a of availableAreas) {
    if (distribution[a]) orderedDist[a] = distribution[a];
  }

  return {
    selected: fisherYatesShuffle(picked, rand),
    distribution: orderedDist,
    availableAreas,
    perAreaBase,
    adjustedTotal: picked.length,
    isExactEqual,
  };
}

// ---------- KAHOOT-STYLE QUIZ SCORING (MAX 5.0 / QUESTION COUNT) ----------

export function computeQuizPointsPerQuestion(questionCount: number, maxScore = 5.0): number {
  const n = Math.max(1, Math.floor(questionCount));
  return Math.round((maxScore / n) * 100) / 100;
}

export function computeQuizGrade(correctCount: number, questionCount: number, maxScore = 5.0): number {
  const n = Math.max(1, Math.floor(questionCount));
  const c = Math.max(0, Math.min(correctCount, n));
  return Math.round(((c / n) * maxScore) * 100) / 100;
}

/**
 * Kahoot competition speed score (for live ranking / awards ONLY, NOT academic grade):
 * - Incorrect answer: 0 points.
 * - Correct answer: linearly scales from 100 points (instant) down to 50 points (at time limit).
 */
export function computeQuizSpeedScore(
  isCorrect: boolean,
  elapsedMs: number,
  timeLimitSeconds: number
): number {
  if (!isCorrect) return 0;
  const maxMs = Math.max(1000, Math.max(1, Number(timeLimitSeconds) || 25) * 1000);
  const ratio = Math.max(0, Math.min(1, (Number.isFinite(elapsedMs) ? elapsedMs : 0) / maxMs));
  return Math.round(100 - 50 * ratio);
}

// ---------- FEEDBACK & IMPROVEMENT PLANS (BOTH EXAMS) ----------

export interface ImprovementPlanItem {
  priority: 'ALTA' | 'MEDIA' | 'REFUERZO';
  area: string;
  competency: string;
  component: string;
  dbaText: string;
  accuracyPct: number;
  failedCount: number;
  totalCount: number;
  diagnosis: string;
  goal: string;
  actions: string[];
  verification: string;
}

export function generateImprovementPlan(
  items: Array<{
    area: string;
    competency: string;
    component?: string;
    dbaText?: string;
    evidence?: string;
    isCorrect: boolean;
  }>,
  audience: 'ESTUDIANTE' | 'DOCENTE' = 'ESTUDIANTE'
): ImprovementPlanItem[] {
  if (items.length === 0) return [];

  const grouped = new Map<
    string,
    {
      area: string;
      competency: string;
      component: string;
      dbaText: string;
      failed: number;
      total: number;
    }
  >();

  for (const item of items) {
    const area = mapToIcfesArea(item.area || 'General');
    const competency = (item.competency || 'Competencia general').trim();
    const component = (item.component || '').trim();
    const dbaText = (item.dbaText || '').trim();
    const key = `${area}||${competency}`;
    const cur = grouped.get(key) ?? {
      area,
      competency,
      component,
      dbaText,
      failed: 0,
      total: 0,
    };
    cur.total += 1;
    if (!item.isCorrect) cur.failed += 1;
    if (!cur.component && component) cur.component = component;
    if (!cur.dbaText && dbaText) cur.dbaText = dbaText;
    grouped.set(key, cur);
  }

  const weakGroups = Array.from(grouped.values())
    .map((g) => ({
      ...g,
      accuracyPct: Math.round(((g.total - g.failed) / g.total) * 100),
    }))
    .filter((g) => g.accuracyPct < 100)
    .sort((a, b) => a.accuracyPct - b.accuracyPct || b.failed - a.failed);

  if (weakGroups.length === 0) {
    return [
      {
        priority: 'REFUERZO',
        area: 'Todas las áreas evaluadas',
        competency: 'Desempeño sobresaliente',
        component: '',
        dbaText: '',
        accuracyPct: 100,
        failedCount: 0,
        totalCount: items.length,
        diagnosis:
          audience === 'DOCENTE'
            ? 'El grupo alcanzó dominio total en los ítems evaluados. Se sugiere avanzar hacia preguntas de mayor complejidad.'
            : 'Respondiste correctamente todas las preguntas evaluadas. ¡Excelente dominio conceptual!',
        goal:
          audience === 'DOCENTE'
            ? 'Profundizar con retos de nivel avanzado (Nivel 4 ICFES).'
            : 'Mantener el rendimiento con ejercicios de profundización y tutoría entre pares.',
        actions:
          audience === 'DOCENTE'
            ? [
                'Asignar talleres de aplicación y preguntas tipo Saber de nivel avanzado.',
                'Integrar a estudiantes destacados como monitores en mesas de estudio.',
              ]
            : [
                'Resolver simulacros de mayor dificultad para sostener el puntaje superior.',
                'Apoyar a compañeros en repaso de las competencias clave.',
              ],
        verification: 'Mantener acierto ≥ 90% en la siguiente evaluación acumulativa.',
      },
    ];
  }

  return weakGroups.slice(0, 8).map((g) => {
    const def = ICFES_FUNDAMENTAL_AREAS.find((a) => a.name === g.area);
    const priority: 'ALTA' | 'MEDIA' | 'REFUERZO' =
      g.accuracyPct < 50 ? 'ALTA' : g.accuracyPct < 75 ? 'MEDIA' : 'REFUERZO';
    const baseStrategies = def?.studyStrategies ?? [
      'Revisar los conceptos esenciales y resolver ejercicios guiados paso a paso.',
      'Socializar dudas específicas y analizar los errores cometidos en cada ítem.',
      'Realizar una nueva práctica corta de verificación al finalizar la semana.',
    ];

    const actions =
      audience === 'DOCENTE'
        ? [
            `Programar sesión de refuerzo focalizada en "${g.competency}" (${g.area})${g.component ? ` — componente ${g.component}` : ''}.`,
            baseStrategies[0],
            'Modelar en clase la resolución paso a paso de los distractores más frecuentes.',
            'Aplicar una actividad corta de seguimiento (3–5 preguntas) antes del cierre de periodo.',
          ]
        : [
            `Repasar los conceptos clave de "${g.competency}" en ${g.area}${g.dbaText ? ` (${g.dbaText})` : ''}.`,
            baseStrategies[0],
            baseStrategies[1] ?? 'Analizar por qué la opción marcada no correspondía al enunciado.',
            'Practicar al menos 3 ejercicios similares antes de la próxima evaluación.',
          ];

    return {
      priority,
      area: g.area,
      competency: g.competency,
      component: g.component,
      dbaText: g.dbaText,
      accuracyPct: g.accuracyPct,
      failedCount: g.failed,
      totalCount: g.total,
      diagnosis:
        audience === 'DOCENTE'
          ? `${g.failed} de ${g.total} respuestas incorrectas (${g.accuracyPct}% de acierto). Se requiere intervención ${priority === 'ALTA' ? 'prioritaria' : 'focalizada'}.`
          : `Obtuviste ${g.accuracyPct}% de acierto (${g.total - g.failed}/${g.total}) en esta competencia.`,
      goal: `Elevar el desempeño en "${g.competency}" (${g.area}) por encima del 75% de acierto.`,
      actions,
      verification:
        audience === 'DOCENTE'
          ? 'Evaluación corta o quiz de recuperación del curso con meta ≥ 75% de aprobación.'
          : 'Aprobar un mini-repaso o quiz del tema con nota igual o superior a 3.8 / 5.0.',
    };
  });
}
