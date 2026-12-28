export type UserRole = 'RECTOR' | 'COORDINADOR' | 'DOCENTE' | 'ESTUDIANTE' | 'ADMIN';
export type CanonicalRole = 'RECTOR' | 'COORDINADOR' | 'DOCENTE' | 'ESTUDIANTE';

export function normalizeRole(role: string | null | undefined): CanonicalRole {
  const r = String(role ?? '').trim().toUpperCase();
  if (r === 'ADMIN' || r === 'RECTOR') return 'RECTOR';
  if (r === 'COORDINADOR') return 'COORDINADOR';
  if (r === 'DOCENTE') return 'DOCENTE';
  return 'ESTUDIANTE';
}

export interface GradingModelConfig {
  id?: number;
  name?: string;
  scaleMin: number;
  scaleMax: number;
  passThreshold: number;
  roundDecimals: number;
  roundMode: 'ROUND' | 'TRUNCATE' | 'CEIL_HALF' | string;
  proceduralWeight: number;
  attitudinalWeight: number;
  autoWeight: number;
  heteroWeight: number;
  coWeight: number;
  heteroStartValue: number;
  heteroMinFloor: number;
  autoAdjustmentMode: 'WEIGHTED_AVG' | 'CAP_BY_HETERO' | 'MIN_WITH_HETERO' | string;
  autoHeteroAlpha: number;
  trafficGreenDelta: number;
  trafficYellowDelta: number;
  trafficRedDelta: number;
}

export const DEFAULT_GRADING_MODEL: GradingModelConfig = {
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
};

export function clamp(val: number, min: number, max: number): number {
  if (Number.isNaN(val)) return min;
  return Math.min(max, Math.max(min, val));
}

export function applyRounding(value: number, decimals: number, mode: string): number {
  const factor = Math.pow(10, Math.max(0, Math.min(3, decimals)));
  if (mode === 'TRUNCATE') {
    return Math.trunc(value * factor + 1e-9) / factor;
  }
  if (mode === 'CEIL_HALF') {
    return Math.ceil(value * factor - 0.05) / factor;
  }
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Distributes 100% equally across N active activities, rounded to 2 decimals
 * so the sum of weights is always exactly 100.00%.
 * Example: N=3 -> [33.34, 33.33, 33.33]; N=4 -> [25, 25, 25, 25].
 */
export function computeEqualWeights(count: number): number[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  const totalBp = 10000; // basis points (100.00%)
  const baseBp = Math.floor(totalBp / n);
  const remainder = totalBp - baseBp * n;
  return Array.from({ length: n }, (_, i) => (baseBp + (i < remainder ? 1 : 0)) / 100);
}

export function computeProceduralScore(
  items: Array<{ score: number | null | undefined; weightPercent: number }>,
  model: GradingModelConfig
): { value: number | null; gradedCount: number; weightCovered: number } {
  let weightedSum = 0;
  let weightTotal = 0;
  let gradedCount = 0;

  for (const item of items) {
    if (item.score !== null && item.score !== undefined && Number.isFinite(item.score)) {
      const w = item.weightPercent > 0 ? item.weightPercent : 1;
      weightedSum += clamp(item.score, model.scaleMin, model.scaleMax) * w;
      weightTotal += w;
      gradedCount += 1;
    }
  }

  if (weightTotal === 0) {
    return { value: null, gradedCount: 0, weightCovered: 0 };
  }

  const raw = clamp(weightedSum / weightTotal, model.scaleMin, model.scaleMax);
  return {
    value: applyRounding(raw, model.roundDecimals, model.roundMode),
    gradedCount,
    weightCovered: Math.round(weightTotal * 100) / 100,
  };
}

export function computeHeteroScore(
  discounts: number[],
  model: GradingModelConfig
): { value: number; totalDiscount: number; eventsCount: number } {
  const totalDiscount = discounts.reduce((acc, d) => acc + (Number.isFinite(d) ? d : 0), 0);
  const raw = clamp(model.heteroStartValue - totalDiscount, model.heteroMinFloor, model.scaleMax);
  return {
    value: applyRounding(raw, model.roundDecimals, model.roundMode),
    totalDiscount: Math.round(totalDiscount * 100) / 100,
    eventsCount: discounts.length,
  };
}

export function computeCoevalScore(
  indicatorScores: Array<{ indicatorId: number; weightPercent: number; scores: number[] }>,
  environmentalImpacts: number[],
  model: GradingModelConfig
): { value: number | null; baseValue: number | null; environmentalDelta: number } {
  let weightedSum = 0;
  let totalWeight = 0;

  for (const ind of indicatorScores) {
    if (!ind.scores.length) continue;
    const avg = ind.scores.reduce((a, b) => a + b, 0) / ind.scores.length;
    const w = ind.weightPercent > 0 ? ind.weightPercent : 1;
    weightedSum += clamp(avg, model.scaleMin, model.scaleMax) * w;
    totalWeight += w;
  }

  const envDelta =
    environmentalImpacts.length > 0
      ? environmentalImpacts.reduce((a, b) => a + b, 0) / environmentalImpacts.length
      : 0;

  if (totalWeight === 0) {
    if (environmentalImpacts.length === 0) {
      return { value: null, baseValue: null, environmentalDelta: 0 };
    }
    const base = model.scaleMax;
    const adj = clamp(base + envDelta, model.scaleMin, model.scaleMax);
    return {
      value: applyRounding(adj, model.roundDecimals, model.roundMode),
      baseValue: applyRounding(base, model.roundDecimals, model.roundMode),
      environmentalDelta: Math.round(envDelta * 100) / 100,
    };
  }

  const baseRaw = clamp(weightedSum / totalWeight, model.scaleMin, model.scaleMax);
  const adjRaw = clamp(baseRaw + envDelta, model.scaleMin, model.scaleMax);
  return {
    value: applyRounding(adjRaw, model.roundDecimals, model.roundMode),
    baseValue: applyRounding(baseRaw, model.roundDecimals, model.roundMode),
    environmentalDelta: Math.round(envDelta * 100) / 100,
  };
}

export function computeAdjustedAutoScore(
  rawAverage: number,
  heteroScore: number,
  model: GradingModelConfig
): number {
  const rawClamped = clamp(rawAverage, model.scaleMin, model.scaleMax);
  const heteroClamped = clamp(heteroScore, model.scaleMin, model.scaleMax);

  let adjusted = rawClamped;
  if (model.autoAdjustmentMode === 'CAP_BY_HETERO') {
    adjusted = Math.min(rawClamped, heteroClamped);
  } else if (model.autoAdjustmentMode === 'WEIGHTED_AVG') {
    const alpha = clamp(model.autoHeteroAlpha, 0, 1);
    adjusted = alpha * rawClamped + (1 - alpha) * heteroClamped;
  } else if (model.autoAdjustmentMode === 'MIN_WITH_HETERO') {
    adjusted = (rawClamped + Math.min(rawClamped, heteroClamped)) / 2;
  }

  return applyRounding(clamp(adjusted, model.scaleMin, model.scaleMax), model.roundDecimals, model.roundMode);
}

export function computeAttitudinalScore(
  components: {
    autoAdjusted: number | null;
    hetero: number | null;
    coeval: number | null;
  },
  model: GradingModelConfig
): number | null {
  let weightedSum = 0;
  let totalWeight = 0;

  if (components.autoAdjusted !== null && model.autoWeight > 0) {
    weightedSum += components.autoAdjusted * model.autoWeight;
    totalWeight += model.autoWeight;
  }
  if (components.hetero !== null && model.heteroWeight > 0) {
    weightedSum += components.hetero * model.heteroWeight;
    totalWeight += model.heteroWeight;
  }
  if (components.coeval !== null && model.coWeight > 0) {
    weightedSum += components.coeval * model.coWeight;
    totalWeight += model.coWeight;
  }

  if (totalWeight === 0) return null;
  const raw = clamp(weightedSum / totalWeight, model.scaleMin, model.scaleMax);
  return applyRounding(raw, model.roundDecimals, model.roundMode);
}

export function computeFinalPeriodGrade(
  procedural: number | null,
  attitudinal: number | null,
  model: GradingModelConfig
): number | null {
  let weightedSum = 0;
  let totalWeight = 0;

  if (procedural !== null && model.proceduralWeight > 0) {
    weightedSum += procedural * model.proceduralWeight;
    totalWeight += model.proceduralWeight;
  }
  if (attitudinal !== null && model.attitudinalWeight > 0) {
    weightedSum += attitudinal * model.attitudinalWeight;
    totalWeight += model.attitudinalWeight;
  }

  if (totalWeight === 0) return null;
  const raw = clamp(weightedSum / totalWeight, model.scaleMin, model.scaleMax);
  return applyRounding(raw, model.roundDecimals, model.roundMode);
}

export function classifyDecreto1290(
  grade: number | null,
  passThreshold = 3.0
): 'Bajo' | 'Básico' | 'Alto' | 'Superior' | 'Sin calificar' {
  if (grade === null || !Number.isFinite(grade)) return 'Sin calificar';
  if (grade < passThreshold) return 'Bajo';
  if (grade < 4.0) return 'Básico';
  if (grade < 4.6) return 'Alto';
  return 'Superior';
}

export function trafficImpactFromStatus(
  status: 'VERDE' | 'AMARILLO' | 'ROJO' | string,
  model: GradingModelConfig
): number {
  if (status === 'VERDE') return model.trafficGreenDelta;
  if (status === 'AMARILLO') return model.trafficYellowDelta;
  if (status === 'ROJO') return model.trafficRedDelta;
  return 0;
}
