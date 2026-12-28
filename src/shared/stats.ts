export interface DescriptiveStats {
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

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

export function computeDescriptiveStats(rawValues: number[]): DescriptiveStats {
  const values = rawValues.filter((v) => Number.isFinite(v));
  const n = values.length;
  if (n === 0) {
    return {
      count: 0,
      mean: 0,
      median: 0,
      mode: [],
      stdDev: 0,
      variance: 0,
      min: 0,
      max: 0,
      range: 0,
      q1: 0,
      q3: 0,
      iqr: 0,
      distribution: [
        { level: 'Bajo', rangeLabel: '1.0–2.9', count: 0, pct: 0 },
        { level: 'Básico', rangeLabel: '3.0–3.9', count: 0, pct: 0 },
        { level: 'Alto', rangeLabel: '4.0–4.5', count: 0, pct: 0 },
        { level: 'Superior', rangeLabel: '4.6–5.0', count: 0, pct: 0 },
      ],
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const median = quantile(sorted, 0.5);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const min = sorted[0];
  const max = sorted[n - 1];
  const variance = sorted.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / n;
  const stdDev = Math.sqrt(variance);

  // Mode(s) rounded to 1 decimal place
  const freq = new Map<number, number>();
  for (const v of sorted) {
    const key = Math.round(v * 10) / 10;
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }
  let bestFreq = 0;
  for (const cnt of freq.values()) {
    if (cnt > bestFreq) bestFreq = cnt;
  }
  const mode = Array.from(freq.entries())
    .filter(([, cnt]) => cnt === bestFreq)
    .map(([val]) => val)
    .sort((a, b) => a - b);

  const buckets: Array<{ level: 'Bajo' | 'Básico' | 'Alto' | 'Superior'; rangeLabel: string; test: (x: number) => boolean }> = [
    { level: 'Bajo', rangeLabel: '1.0–2.9', test: (x) => x < 3.0 },
    { level: 'Básico', rangeLabel: '3.0–3.9', test: (x) => x >= 3.0 && x < 4.0 },
    { level: 'Alto', rangeLabel: '4.0–4.5', test: (x) => x >= 4.0 && x < 4.6 },
    { level: 'Superior', rangeLabel: '4.6–5.0', test: (x) => x >= 4.6 },
  ];

  const distribution = buckets.map((b) => {
    const count = sorted.filter(b.test).length;
    return { level: b.level, rangeLabel: b.rangeLabel, count, pct: Math.round((count / n) * 100) };
  });

  return {
    count: n,
    mean: round2(mean),
    median: round2(median),
    mode,
    stdDev: round2(stdDev),
    variance: round2(variance),
    min: round2(min),
    max: round2(max),
    range: round2(max - min),
    q1: round2(q1),
    q3: round2(q3),
    iqr: round2(q3 - q1),
    distribution,
  };
}

export function fisherYatesShuffle<T>(arr: T[], rand: () => number = Math.random): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Randomly selects `totalQuestions` distributed as evenly as possible across all available areas,
 * then shuffles the final question order automatically.
 */
export function selectBalancedQuestionsByArea<T extends { id: number; area: string }>(
  pool: T[],
  totalQuestions: number,
  rand: () => number = Math.random
): { selected: T[]; distribution: Record<string, number> } {
  const target = Math.min(Math.max(1, totalQuestions), pool.length);
  const byArea = new Map<string, T[]>();
  for (const q of pool) {
    const areaKey = (q.area || 'General').trim();
    const list = byArea.get(areaKey) ?? [];
    list.push(q);
    byArea.set(areaKey, list);
  }

  // Shuffle questions within each area and shuffle area order for fair remainders
  const areas = fisherYatesShuffle(Array.from(byArea.keys()), rand);
  for (const area of areas) {
    byArea.set(area, fisherYatesShuffle(byArea.get(area)!, rand));
  }

  const picked: T[] = [];
  const distribution: Record<string, number> = {};
  const cursors = new Map<string, number>(areas.map((a) => [a, 0]));

  // Round-robin guarantees equal distribution across all available areas
  let progress = true;
  while (picked.length < target && progress) {
    progress = false;
    for (const area of areas) {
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

  return {
    selected: fisherYatesShuffle(picked, rand),
    distribution,
  };
}
