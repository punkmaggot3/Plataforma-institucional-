import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  QUESTION_CSV_HEADERS,
  STUDENT_CSV_HEADERS,
  TEACHER_CSV_HEADERS,
  COORDINATOR_CSV_HEADERS,
  COURSE_CSV_HEADERS,
  SUBJECT_CSV_HEADERS,
  parseQuestionsCsv,
  parseStudentsCsv,
  parseTeachersCsv,
  parseCoordinatorsCsv,
  parseCoursesCsv,
  parseSubjectsCsv,
  toCsv,
} from '../src/shared/csv.ts';
import { normalizeRole } from '../src/shared/grading.ts';
import { computeDescriptiveStats, selectBalancedQuestionsByArea } from '../src/shared/stats.ts';
import { hashPassword, verifyPassword } from '../src/server/password.ts';
import { canManageUserRecord, hasRole } from '../src/middleware/auth.ts';

describe('Seguridad de claves (scrypt)', () => {
  it('genera hash distinto por sal y verifica correctamente', () => {
    const h1 = hashPassword('ClaveSegura2026!');
    const h2 = hashPassword('ClaveSegura2026!');
    assert.notEqual(h1, h2);
    assert.equal(h1.includes('ClaveSegura2026!'), false);
    assert.equal(verifyPassword('ClaveSegura2026!', h1), true);
    assert.equal(verifyPassword('clave-incorrecta', h1), false);
  });
});

describe('Control de acceso por rol (RBAC estricto)', () => {
  it('normaliza ADMIN legacy a RECTOR y valida permisos', () => {
    assert.equal(normalizeRole('ADMIN'), 'RECTOR');
    assert.equal(normalizeRole('RECTOR'), 'RECTOR');
    assert.equal(normalizeRole('COORDINADOR'), 'COORDINADOR');
    assert.equal(normalizeRole('DOCENTE'), 'DOCENTE');
    assert.equal(normalizeRole('ESTUDIANTE'), 'ESTUDIANTE');
    assert.equal(hasRole('ADMIN', ['RECTOR']), true);
    assert.equal(hasRole('ESTUDIANTE', ['RECTOR', 'COORDINADOR']), false);
  });

  it('Coordinador solo gestiona estudiantes de su propia sede', () => {
    const coord = {
      id: 2, uid: 'u2', email: 'c@iet.edu.co', firstName: 'Marta', lastName: 'F',
      fullName: 'Marta F', documentNumber: '52890123', role: 'COORDINADOR' as const,
      specialty: '', campusId: 1, shift: 'Mañana', assignedCourseId: null, assignedGradeId: null,
      mustChangePassword: false, active: true,
    };
    assert.equal(canManageUserRecord(coord, { role: 'ESTUDIANTE', campusId: 1 }), true);
    assert.equal(canManageUserRecord(coord, { role: 'ESTUDIANTE', campusId: 2 }), false);
    assert.equal(canManageUserRecord(coord, { role: 'DOCENTE', campusId: 1 }), false);
    assert.equal(canManageUserRecord(coord, { role: 'COORDINADOR', campusId: 1 }), false);
  });

  it('Rector gestiona cualquier rol y sede', () => {
    const rector = {
      id: 1, uid: 'u1', email: 'r@iet.edu.co', firstName: 'Alfredo', lastName: 'D',
      fullName: 'Alfredo D', documentNumber: '1001', role: 'RECTOR' as const,
      specialty: '', campusId: null, shift: 'Mañana', assignedCourseId: null, assignedGradeId: null,
      mustChangePassword: false, active: true,
    };
    assert.equal(canManageUserRecord(rector, { role: 'DOCENTE', campusId: 2 }), true);
    assert.equal(canManageUserRecord(rector, { role: 'COORDINADOR', campusId: 1 }), true);
    assert.equal(canManageUserRecord(rector, { role: 'ESTUDIANTE', campusId: 2 }), true);
  });
});

describe('Pruebas diagnósticas aleatorias sin área principal', () => {
  it('reparte preguntas equitativamente entre áreas disponibles', () => {
    const pool = [
      { id: 1, area: 'Matemáticas' },
      { id: 2, area: 'Matemáticas' },
      { id: 3, area: 'Matemáticas' },
      { id: 4, area: 'Lenguaje' },
      { id: 5, area: 'Lenguaje' },
      { id: 6, area: 'Ciencias Naturales' },
      { id: 7, area: 'Ciencias Naturales' },
    ];
    const picked = selectBalancedQuestionsByArea(pool, 6);
    assert.equal(picked.selected.length, 6);
    assert.equal(picked.distribution['Matemáticas'], 2);
    assert.equal(picked.distribution['Lenguaje'], 2);
    assert.equal(picked.distribution['Ciencias Naturales'], 2);
  });
});

describe('Estadísticas descriptivas completas', () => {
  it('calcula media, mediana, moda, desviación estándar, IQR y distribución', () => {
    const stats = computeDescriptiveStats([2.0, 3.0, 3.0, 4.0, 5.0]);
    assert.equal(stats.count, 5);
    assert.equal(stats.mean, 3.4);
    assert.equal(stats.median, 3);
    assert.deepEqual(stats.mode, [3]);
    assert.equal(stats.min, 2);
    assert.equal(stats.max, 5);
    assert.equal(stats.range, 3);
    assert.ok(stats.stdDev > 1.0 && stats.stdDev < 1.1);
    assert.equal(stats.distribution.find((d) => d.level === 'Bajo')?.count, 1);
    assert.equal(stats.distribution.find((d) => d.level === 'Básico')?.count, 2);
    assert.equal(stats.distribution.find((d) => d.level === 'Alto')?.count, 1);
    assert.equal(stats.distribution.find((d) => d.level === 'Superior')?.count, 1);
  });
});

describe('Importación y exportación CSV estricta', () => {
  it('valida orden exacto de las 14 columnas en banco de preguntas', () => {
    const badCsv = toCsv(
      ['area', 'grado', 'dba', 'competencia', 'componente o eje', 'nivel', 'evidencia', 'contexto', 'pregunta', 'opcion A', 'opcion B', 'opcion C', 'opcion D', 'respuesta correcta'],
      [['Mat', '7', 'DBA1', 'Comp', 'Eje', 'Medio', 'Ev', 'Ctx', 'Pregunta?', 'A', 'B', 'C', 'D', 'A']]
    );
    const badRes = parseQuestionsCsv(badCsv);
    assert.equal(badRes.rows.length, 0);
    assert.ok(badRes.errors.length > 0);

    const goodCsv = toCsv([...QUESTION_CSV_HEADERS], [
      ['7', 'Matemáticas', 'DBA-1', 'Resolución', 'Numérico', '', 'Evidencia 1', 'Contexto', '¿Cuánto es 2+2?', '3', '4', '5', '6', 'B'],
    ]);
    const goodRes = parseQuestionsCsv(goodCsv);
    assert.equal(goodRes.errors.length, 0);
    assert.equal(goodRes.rows.length, 1);
    assert.equal(goodRes.rows[0].correctOption, 'B');
  });

  it('valida plantillas de estudiantes, docentes y coordinadores y detecta duplicados', () => {
    const stuCsv = toCsv([...STUDENT_CSV_HEADERS], [
      ['Ana', 'Pérez', '10001', '7', '703', 'Sede Principal', 'Mañana', 'Clave123'],
      ['Luis', 'Gómez', '10001', '7', '703', 'Sede Principal', 'Mañana', 'Clave456'],
    ]);
    const stuRes = parseStudentsCsv(stuCsv);
    assert.equal(stuRes.rows.length, 1);
    assert.ok(stuRes.errors.some((e) => e.message.toLowerCase().includes('duplicado')));

    const docCsv = toCsv([...TEACHER_CSV_HEADERS], [
      ['Carlos', 'Ruiz', '20001', 'ClaveDoc1', '703', 'Sede Principal', 'Mañana'],
      ['Elena', 'Vega', '20002', 'ClaveDoc2', '', 'Sede Principal', 'Tarde'],
    ]);
    const docRes = parseTeachersCsv(docCsv);
    assert.equal(docRes.errors.length, 0);
    assert.equal(docRes.rows.length, 2);
    assert.equal(docRes.rows[0].assignedCourseCode, '703');
    assert.equal(docRes.rows[1].assignedCourseCode, '');

    const coordCsv = toCsv([...COORDINATOR_CSV_HEADERS], [
      ['Marta', 'Díaz', '30001', 'ClaveCoord1', 'Sede Principal'],
    ]);
    assert.equal(parseCoordinatorsCsv(coordCsv).errors.length, 0);
  });

  it('valida plantillas de cursos y materias y detecta duplicados o tipos inválidos', () => {
    const courseCsv = toCsv([...COURSE_CSV_HEADERS], [
      ['Sede Principal', '7', '706', 'Séptimo 706', 'Tarde', '2026', '35'],
      ['Sede Principal', '7', '706', 'Séptimo 706 dup', 'Tarde', '2026', '35'],
      ['Sede Principal', '7', '707', 'Séptimo 707', 'Mañana', '20xx', '0'],
    ]);
    const cRes = parseCoursesCsv(courseCsv);
    assert.equal(cRes.rows.length, 1);
    assert.ok(cRes.errors.some((e) => e.message.toLowerCase().includes('duplicado')));
    assert.ok(cRes.errors.some((e) => e.field === 'anio_academico'));
    assert.ok(cRes.errors.some((e) => e.field === 'capacidad'));

    const subjCsv = toCsv([...SUBJECT_CSV_HEADERS], [
      ['FIS-7', 'Física Aplicada', 'Ciencias Naturales', 'Mecánica básica'],
      ['FIS-7', 'Física Duplicada', 'Ciencias Naturales', ''],
    ]);
    const sRes = parseSubjectsCsv(subjCsv);
    assert.equal(sRes.rows.length, 1);
    assert.equal(sRes.rows[0].code, 'FIS-7');
    assert.ok(sRes.errors.some((e) => e.message.toLowerCase().includes('duplicado')));
  });

  it('neutraliza fórmulas peligrosas en exportación CSV', () => {
    const out = toCsv(['col'], [['=CMD("calc")']]);
    assert.ok(out.includes("'=CMD"));
  });
});
