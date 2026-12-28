import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeIcfesScores,
  computeQuizGrade,
  computeQuizPointsPerQuestion,
  generateImprovementPlan,
  getIcfesAreaLevel,
  mapToIcfesArea,
  selectIcfesBalancedQuestions,
} from '../src/shared/icfes.ts';

test('mapToIcfesArea maps Colombian subject names to the 5 fundamental ICFES areas', () => {
  assert.equal(mapToIcfesArea('Lengua Castellana'), 'Lectura Crítica');
  assert.equal(mapToIcfesArea('Español'), 'Lectura Crítica');
  assert.equal(mapToIcfesArea('Álgebra'), 'Matemáticas');
  assert.equal(mapToIcfesArea('Ciencias Sociales'), 'Sociales y Ciudadanas');
  assert.equal(mapToIcfesArea('Física'), 'Ciencias Naturales');
  assert.equal(mapToIcfesArea('Biología'), 'Ciencias Naturales');
  assert.equal(mapToIcfesArea('Inglés'), 'Inglés');
  assert.equal(mapToIcfesArea('Tecnología e Informática'), 'Tecnología e Informática');
});

test('computeIcfesScores applies official Saber 11 weighted 0–500 formula and English levels', () => {
  const full = computeIcfesScores([
    { area: 'Lectura Crítica', isCorrect: true },
    { area: 'Matemáticas', isCorrect: true },
    { area: 'Sociales y Ciudadanas', isCorrect: true },
    { area: 'Ciencias Naturales', isCorrect: true },
    { area: 'Inglés', isCorrect: true },
  ]);
  assert.equal(full.globalScore, 500);
  assert.equal(full.scoreScaled5, 5.0);
  assert.equal(full.globalLevel.code, 'Superior');

  // Official weights: 3, 3, 3, 3, 1 (total = 13). Only English correct (100 * 1 / 13 * 5 = 38.46 -> 38)
  const onlyEnglish = computeIcfesScores([
    { area: 'Lectura Crítica', isCorrect: false },
    { area: 'Matemáticas', isCorrect: false },
    { area: 'Sociales y Ciudadanas', isCorrect: false },
    { area: 'Ciencias Naturales', isCorrect: false },
    { area: 'Inglés', isCorrect: true },
  ]);
  assert.equal(onlyEnglish.globalScore, 38);
  assert.equal(getIcfesAreaLevel('Inglés', 100).code, 'B+');
  assert.equal(getIcfesAreaLevel('Inglés', 60).code, 'A2');
  assert.equal(getIcfesAreaLevel('Inglés', 20).code, 'A-');
  assert.equal(getIcfesAreaLevel('Matemáticas', 80).code, 'Nivel 4');
  assert.equal(getIcfesAreaLevel('Matemáticas', 20).code, 'Nivel 1');

  // Partial areas prorate cleanly so 100% stays 500
  const partial = computeIcfesScores([
    { area: 'Matemáticas', isCorrect: true },
    { area: 'Lectura Crítica', isCorrect: false },
  ]);
  assert.equal(partial.globalScore, 250);
  assert.equal(partial.globalLevel.code, 'Básico');
});

test('selectIcfesBalancedQuestions adjusts equitably across available areas', () => {
  const pool = [
    ...Array.from({ length: 5 }, (_, i) => ({ id: i + 1, area: 'Matemáticas' })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: i + 10, area: 'Lenguaje' })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: i + 20, area: 'Ciencias Naturales' })),
  ];
  const res = selectIcfesBalancedQuestions(pool, 10, {
    adjustToEqualMultiple: true,
    rand: () => 0.42,
  });
  assert.equal(res.adjustedTotal, 9);
  assert.equal(res.isExactEqual, true);
  assert.equal(res.distribution['Matemáticas'], 3);
  assert.equal(res.distribution['Lectura Crítica'], 3);
  assert.equal(res.distribution['Ciencias Naturales'], 3);
});

test('computeQuizPointsPerQuestion and computeQuizGrade divide max 5.0 equitably by question count', () => {
  assert.equal(computeQuizPointsPerQuestion(4, 5.0), 1.25);
  assert.equal(computeQuizPointsPerQuestion(10, 5.0), 0.5);
  assert.equal(computeQuizGrade(3, 4, 5.0), 3.75);
  assert.equal(computeQuizGrade(10, 10, 5.0), 5.0);
  assert.equal(computeQuizGrade(15, 10, 5.0), 5.0); // capped at 5.0
  assert.equal(computeQuizGrade(0, 5, 5.0), 0);
});

test('generateImprovementPlan prioritizes weak competencies for students and teachers', () => {
  const items = [
    { area: 'Matemáticas', competency: 'Álgebra', isCorrect: false },
    { area: 'Matemáticas', competency: 'Álgebra', isCorrect: false },
    { area: 'Matemáticas', competency: 'Geometría', isCorrect: true },
    { area: 'Matemáticas', competency: 'Geometría', isCorrect: false },
    { area: 'Lectura Crítica', competency: 'Inferencia', isCorrect: true },
  ];
  const studentPlan = generateImprovementPlan(items, 'ESTUDIANTE');
  assert.equal(studentPlan.length, 2);
  assert.equal(studentPlan[0].competency, 'Álgebra');
  assert.equal(studentPlan[0].priority, 'ALTA');
  assert.equal(studentPlan[1].competency, 'Geometría');
  assert.equal(studentPlan[1].priority, 'MEDIA');

  const teacherPlan = generateImprovementPlan(items, 'DOCENTE');
  assert.match(teacherPlan[0].diagnosis, /respuestas incorrectas/i);

  const perfectPlan = generateImprovementPlan(
    [{ area: 'Matemáticas', competency: 'Álgebra', isCorrect: true }],
    'ESTUDIANTE'
  );
  assert.equal(perfectPlan.length, 1);
  assert.equal(perfectPlan[0].accuracyPct, 100);
});
