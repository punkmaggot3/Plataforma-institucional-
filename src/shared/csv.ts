export interface CsvRowError {
  row: number;
  field: string;
  message: string;
}

export interface CsvParseResult<T> {
  rows: T[];
  errors: CsvRowError[];
  totalLines: number;
}

export const QUESTION_CSV_HEADERS = [
  'grado',
  'area',
  'dba',
  'competencia',
  'componente_eje',
  'nivel',
  'evidencia',
  'contexto',
  'pregunta',
  'opcion_a',
  'opcion_b',
  'opcion_c',
  'opcion_d',
  'respuesta_correcta',
] as const;

export const STUDENT_CSV_HEADERS = [
  'nombres',
  'apellidos',
  'documento',
  'grado',
  'curso',
  'sede',
  'jornada',
  'clave',
] as const;

export const TEACHER_CSV_HEADERS = [
  'nombres',
  'apellidos',
  'documento',
  'clave',
  'curso_asignado',
  'sede',
  'jornada',
] as const;

export const COORDINATOR_CSV_HEADERS = [
  'nombres',
  'apellidos',
  'documento',
  'clave',
  'sede',
] as const;

export const COURSE_CSV_HEADERS = [
  'sede',
  'grado',
  'codigo',
  'nombre',
  'jornada',
  'anio_academico',
  'capacidad',
] as const;

export const SUBJECT_CSV_HEADERS = [
  'codigo',
  'nombre',
  'area',
  'descripcion',
] as const;

export const VALID_SHIFTS = ['Mañana', 'Tarde', 'Noche', 'Única', 'Manana', 'Unica'];

export function normalizeShift(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === 'mañana' || s === 'manana') return 'Mañana';
  if (s === 'tarde') return 'Tarde';
  if (s === 'noche' || s === 'nocturna') return 'Noche';
  if (s === 'única' || s === 'unica') return 'Única';
  return raw.trim();
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const sanitized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (sanitized.includes(',') || sanitized.includes('"') || sanitized.includes('\n')) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

export function toCsv(headers: readonly string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

function splitCsvLines(csvText: string): string[] {
  return csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

// 1. Banco de preguntas — 14 columnas en orden exacto
export interface QuestionCsvRow {
  rowNumber: number;
  gradeCode: string;
  area: string;
  dbaText: string;
  competency: string;
  component: string;
  level: string;
  evidence: string;
  context: string;
  prompt: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctOption: 'A' | 'B' | 'C' | 'D';
}

export function parseQuestionsCsv(csvText: string): CsvParseResult<QuestionCsvRow> {
  const rawLines = splitCsvLines(csvText);
  if (rawLines.length < 2) {
    return {
      rows: [],
      errors: [{ row: 1, field: 'archivo', message: 'El CSV debe incluir encabezado y al menos una pregunta.' }],
      totalLines: Math.max(0, rawLines.length - 1),
    };
  }

  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().trim());
  const exactOrderMatch =
    headers.length === QUESTION_CSV_HEADERS.length &&
    QUESTION_CSV_HEADERS.every((col, idx) => headers[idx] === col);

  if (!exactOrderMatch) {
    return {
      rows: [],
      errors: [
        {
          row: 1,
          field: 'encabezados',
          message: `Las columnas deben ir en el orden exacto: ${QUESTION_CSV_HEADERS.join(', ')}`,
        },
      ],
      totalLines: rawLines.length - 1,
    };
  }

  const rows: QuestionCsvRow[] = [];
  const errors: CsvRowError[] = [];
  const seenPrompts = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const rowNum = i + 1;
    const [
      gradeCode = '',
      area = '',
      dbaText = '',
      competency = '',
      component = '',
      level = '',
      evidence = '',
      context = '',
      prompt = '',
      optionA = '',
      optionB = '',
      optionC = '',
      optionD = '',
      correctRaw = '',
    ] = cols;

    if (!gradeCode) errors.push({ row: rowNum, field: 'grado', message: 'El grado es obligatorio.' });
    if (!area) errors.push({ row: rowNum, field: 'area', message: 'El área es obligatoria.' });
    if (!dbaText) errors.push({ row: rowNum, field: 'dba', message: 'El DBA es obligatorio.' });
    if (!competency) errors.push({ row: rowNum, field: 'competencia', message: 'La competencia es obligatoria.' });
    if (!component) errors.push({ row: rowNum, field: 'componente_eje', message: 'El componente o eje es obligatorio.' });
    if (!evidence) errors.push({ row: rowNum, field: 'evidencia', message: 'La evidencia es obligatoria.' });
    if (!prompt) errors.push({ row: rowNum, field: 'pregunta', message: 'La pregunta es obligatoria.' });
    if (!optionA || !optionB || !optionC || !optionD) {
      errors.push({ row: rowNum, field: 'opciones', message: 'Las 4 opciones (A, B, C, D) son obligatorias.' });
    }
    const correctOption = correctRaw.toUpperCase();
    if (!['A', 'B', 'C', 'D'].includes(correctOption)) {
      errors.push({ row: rowNum, field: 'respuesta_correcta', message: `Respuesta inválida "${correctRaw}". Use A, B, C o D.` });
    }
    const promptKey = `${gradeCode.toLowerCase()}|${area.toLowerCase()}|${prompt.toLowerCase()}`;
    if (prompt && seenPrompts.has(promptKey)) {
      errors.push({ row: rowNum, field: 'pregunta', message: 'Pregunta duplicada en el archivo CSV.' });
    }
    if (errors.some((e) => e.row === rowNum)) continue;

    seenPrompts.add(promptKey);
    rows.push({
      rowNumber: rowNum,
      gradeCode,
      area,
      dbaText,
      competency,
      component,
      level,
      evidence,
      context,
      prompt,
      optionA,
      optionB,
      optionC,
      optionD,
      correctOption: correctOption as 'A' | 'B' | 'C' | 'D',
    });
  }

  return { rows, errors, totalLines: rawLines.length - 1 };
}

// 2. Estudiantes CSV
export interface StudentCsvRow {
  rowNumber: number;
  firstName: string;
  lastName: string;
  documentNumber: string;
  gradeCode: string;
  courseCode: string;
  campusName: string;
  shift: string;
  password: string;
}

export function parseStudentsCsv(csvText: string): CsvParseResult<StudentCsvRow> {
  const rawLines = splitCsvLines(csvText);
  if (rawLines.length < 2) {
    return { rows: [], errors: [{ row: 1, field: 'archivo', message: 'El CSV debe incluir encabezado y al menos un estudiante.' }], totalLines: 0 };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().trim());
  const missing = STUDENT_CSV_HEADERS.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    return { rows: [], errors: [{ row: 1, field: 'encabezados', message: `Faltan columnas: ${missing.join(', ')}` }], totalLines: rawLines.length - 1 };
  }
  const get = (cols: string[], name: string) => (cols[headers.indexOf(name)] ?? '').trim();
  const rows: StudentCsvRow[] = [];
  const errors: CsvRowError[] = [];
  const seenDocs = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const rowNum = i + 1;
    const firstName = get(cols, 'nombres');
    const lastName = get(cols, 'apellidos');
    const documentNumber = get(cols, 'documento');
    const gradeCode = get(cols, 'grado');
    const courseCode = get(cols, 'curso');
    const campusName = get(cols, 'sede');
    const shiftRaw = get(cols, 'jornada');
    const password = get(cols, 'clave');

    if (firstName.length < 2) errors.push({ row: rowNum, field: 'nombres', message: 'Nombres obligatorios.' });
    if (lastName.length < 2) errors.push({ row: rowNum, field: 'apellidos', message: 'Apellidos obligatorios.' });
    if (!/^\d{5,15}$/.test(documentNumber)) errors.push({ row: rowNum, field: 'documento', message: 'Documento inválido (5 a 15 dígitos).' });
    if (seenDocs.has(documentNumber)) errors.push({ row: rowNum, field: 'documento', message: `Documento duplicado en el archivo: ${documentNumber}` });
    if (!gradeCode) errors.push({ row: rowNum, field: 'grado', message: 'Grado obligatorio.' });
    if (!courseCode) errors.push({ row: rowNum, field: 'curso', message: 'Curso obligatorio (ej. 704).' });
    if (!campusName) errors.push({ row: rowNum, field: 'sede', message: 'Sede obligatoria.' });
    if (!VALID_SHIFTS.some((s) => s.toLowerCase() === shiftRaw.toLowerCase())) {
      errors.push({ row: rowNum, field: 'jornada', message: `Jornada inválida "${shiftRaw}". Use Mañana, Tarde, Noche o Única.` });
    }
    if (password.length < 6) errors.push({ row: rowNum, field: 'clave', message: 'La clave debe tener al menos 6 caracteres.' });
    if (errors.some((e) => e.row === rowNum)) continue;

    seenDocs.add(documentNumber);
    rows.push({
      rowNumber: rowNum,
      firstName,
      lastName,
      documentNumber,
      gradeCode,
      courseCode,
      campusName,
      shift: normalizeShift(shiftRaw),
      password,
    });
  }
  return { rows, errors, totalLines: rawLines.length - 1 };
}

// 3. Docentes CSV
export interface TeacherCsvRow {
  rowNumber: number;
  firstName: string;
  lastName: string;
  documentNumber: string;
  password: string;
  assignedCourseCode: string; // Opcional: vacío = sin dirección de curso
  assignedGradeCode: string; // Legado opcional
  campusName: string;
  shift: string;
}

export function parseTeachersCsv(csvText: string): CsvParseResult<TeacherCsvRow> {
  const rawLines = splitCsvLines(csvText);
  if (rawLines.length < 2) {
    return { rows: [], errors: [{ row: 1, field: 'archivo', message: 'El CSV debe incluir encabezado y al menos un docente.' }], totalLines: 0 };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().trim());
  const required = ['nombres', 'apellidos', 'documento', 'clave', 'sede', 'jornada'];
  const missing = required.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    return { rows: [], errors: [{ row: 1, field: 'encabezados', message: `Faltan columnas: ${missing.join(', ')}` }], totalLines: rawLines.length - 1 };
  }
  const get = (cols: string[], name: string) => {
    const idx = headers.indexOf(name);
    return idx >= 0 ? (cols[idx] ?? '').trim() : '';
  };
  const rows: TeacherCsvRow[] = [];
  const errors: CsvRowError[] = [];
  const seenDocs = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const rowNum = i + 1;
    const firstName = get(cols, 'nombres');
    const lastName = get(cols, 'apellidos');
    const documentNumber = get(cols, 'documento');
    const password = get(cols, 'clave');
    const assignedCourseCode = get(cols, 'curso_asignado');
    const assignedGradeCode = get(cols, 'grado_asignado');
    const campusName = get(cols, 'sede');
    const shiftRaw = get(cols, 'jornada');

    if (firstName.length < 2) errors.push({ row: rowNum, field: 'nombres', message: 'Nombres obligatorios.' });
    if (lastName.length < 2) errors.push({ row: rowNum, field: 'apellidos', message: 'Apellidos obligatorios.' });
    if (!/^\d{5,15}$/.test(documentNumber)) errors.push({ row: rowNum, field: 'documento', message: 'Documento inválido (5 a 15 dígitos).' });
    if (seenDocs.has(documentNumber)) errors.push({ row: rowNum, field: 'documento', message: `Documento duplicado: ${documentNumber}` });
    if (password.length < 6) errors.push({ row: rowNum, field: 'clave', message: 'Clave mínima de 6 caracteres.' });
    if (!campusName) errors.push({ row: rowNum, field: 'sede', message: 'Sede obligatoria.' });
    if (!VALID_SHIFTS.some((s) => s.toLowerCase() === shiftRaw.toLowerCase())) {
      errors.push({ row: rowNum, field: 'jornada', message: `Jornada inválida "${shiftRaw}".` });
    }
    if (errors.some((e) => e.row === rowNum)) continue;

    seenDocs.add(documentNumber);
    rows.push({
      rowNumber: rowNum,
      firstName,
      lastName,
      documentNumber,
      password,
      assignedCourseCode,
      assignedGradeCode,
      campusName,
      shift: normalizeShift(shiftRaw),
    });
  }
  return { rows, errors, totalLines: rawLines.length - 1 };
}

// 4. Coordinadores CSV
export interface CoordinatorCsvRow {
  rowNumber: number;
  firstName: string;
  lastName: string;
  documentNumber: string;
  password: string;
  campusName: string;
}

export function parseCoordinatorsCsv(csvText: string): CsvParseResult<CoordinatorCsvRow> {
  const rawLines = splitCsvLines(csvText);
  if (rawLines.length < 2) {
    return { rows: [], errors: [{ row: 1, field: 'archivo', message: 'El CSV debe incluir encabezado y al menos un coordinador.' }], totalLines: 0 };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().trim());
  const missing = COORDINATOR_CSV_HEADERS.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    return { rows: [], errors: [{ row: 1, field: 'encabezados', message: `Faltan columnas: ${missing.join(', ')}` }], totalLines: rawLines.length - 1 };
  }
  const get = (cols: string[], name: string) => (cols[headers.indexOf(name)] ?? '').trim();
  const rows: CoordinatorCsvRow[] = [];
  const errors: CsvRowError[] = [];
  const seenDocs = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const rowNum = i + 1;
    const firstName = get(cols, 'nombres');
    const lastName = get(cols, 'apellidos');
    const documentNumber = get(cols, 'documento');
    const password = get(cols, 'clave');
    const campusName = get(cols, 'sede');

    if (firstName.length < 2) errors.push({ row: rowNum, field: 'nombres', message: 'Nombres obligatorios.' });
    if (lastName.length < 2) errors.push({ row: rowNum, field: 'apellidos', message: 'Apellidos obligatorios.' });
    if (!/^\d{5,15}$/.test(documentNumber)) errors.push({ row: rowNum, field: 'documento', message: 'Documento inválido (5 a 15 dígitos).' });
    if (seenDocs.has(documentNumber)) errors.push({ row: rowNum, field: 'documento', message: `Documento duplicado: ${documentNumber}` });
    if (password.length < 6) errors.push({ row: rowNum, field: 'clave', message: 'Clave mínima de 6 caracteres.' });
    if (!campusName) errors.push({ row: rowNum, field: 'sede', message: 'Sede obligatoria.' });
    if (errors.some((e) => e.row === rowNum)) continue;

    seenDocs.add(documentNumber);
    rows.push({ rowNumber: rowNum, firstName, lastName, documentNumber, password, campusName });
  }
  return { rows, errors, totalLines: rawLines.length - 1 };
}

// 5. Cursos CSV
export interface CourseCsvRow {
  rowNumber: number;
  campusName: string;
  gradeCode: string;
  code: string;
  name: string;
  shift: string;
  academicYear: number;
  capacity: number;
}

export function parseCoursesCsv(csvText: string): CsvParseResult<CourseCsvRow> {
  const rawLines = splitCsvLines(csvText);
  if (rawLines.length < 2) {
    return { rows: [], errors: [{ row: 1, field: 'archivo', message: 'El CSV debe incluir encabezado y al menos un curso.' }], totalLines: 0 };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().trim());
  const missing = COURSE_CSV_HEADERS.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    return { rows: [], errors: [{ row: 1, field: 'encabezados', message: `Faltan columnas: ${missing.join(', ')}` }], totalLines: rawLines.length - 1 };
  }
  const get = (cols: string[], name: string) => (cols[headers.indexOf(name)] ?? '').trim();
  const rows: CourseCsvRow[] = [];
  const errors: CsvRowError[] = [];
  const seenKeys = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const rowNum = i + 1;
    const campusName = get(cols, 'sede');
    const gradeCode = get(cols, 'grado');
    const code = get(cols, 'codigo').toUpperCase();
    const name = get(cols, 'nombre');
    const shiftRaw = get(cols, 'jornada');
    const yearRaw = get(cols, 'anio_academico');
    const capacityRaw = get(cols, 'capacidad');

    if (!campusName) errors.push({ row: rowNum, field: 'sede', message: 'La sede es obligatoria.' });
    if (!gradeCode) errors.push({ row: rowNum, field: 'grado', message: 'El grado es obligatorio.' });
    if (code.length < 2) errors.push({ row: rowNum, field: 'codigo', message: 'El código del curso es obligatorio (ej. 704).' });
    if (name.length < 2) errors.push({ row: rowNum, field: 'nombre', message: 'El nombre del curso es obligatorio.' });
    if (!VALID_SHIFTS.some((s) => s.toLowerCase() === shiftRaw.toLowerCase())) {
      errors.push({ row: rowNum, field: 'jornada', message: `Jornada inválida "${shiftRaw}". Use Mañana, Tarde, Noche o Única.` });
    }
    const academicYear = Number(yearRaw);
    if (!Number.isInteger(academicYear) || academicYear < 2000 || academicYear > 2100) {
      errors.push({ row: rowNum, field: 'anio_academico', message: `Año académico inválido "${yearRaw}".` });
    }
    const capacity = Number(capacityRaw);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) {
      errors.push({ row: rowNum, field: 'capacidad', message: `Capacidad inválida "${capacityRaw}" (entero entre 1 y 100).` });
    }
    const shift = normalizeShift(shiftRaw);
    const key = `${campusName.toLowerCase()}|${code.toLowerCase()}|${shift.toLowerCase()}|${academicYear}`;
    if (code && seenKeys.has(key)) {
      errors.push({ row: rowNum, field: 'codigo', message: `Curso duplicado en el archivo: ${code} (${campusName}, ${shift}, ${academicYear}).` });
    }
    if (errors.some((e) => e.row === rowNum)) continue;

    seenKeys.add(key);
    rows.push({ rowNumber: rowNum, campusName, gradeCode, code, name, shift, academicYear, capacity });
  }
  return { rows, errors, totalLines: rawLines.length - 1 };
}

// 6. Materias CSV
export interface SubjectCsvRow {
  rowNumber: number;
  code: string;
  name: string;
  area: string;
  description: string;
}

export function parseSubjectsCsv(csvText: string): CsvParseResult<SubjectCsvRow> {
  const rawLines = splitCsvLines(csvText);
  if (rawLines.length < 2) {
    return { rows: [], errors: [{ row: 1, field: 'archivo', message: 'El CSV debe incluir encabezado y al menos una materia.' }], totalLines: 0 };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().trim());
  const missing = SUBJECT_CSV_HEADERS.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    return { rows: [], errors: [{ row: 1, field: 'encabezados', message: `Faltan columnas: ${missing.join(', ')}` }], totalLines: rawLines.length - 1 };
  }
  const get = (cols: string[], name: string) => (cols[headers.indexOf(name)] ?? '').trim();
  const rows: SubjectCsvRow[] = [];
  const errors: CsvRowError[] = [];
  const seenCodes = new Set<string>();

  for (let i = 1; i < rawLines.length; i += 1) {
    const cols = parseCsvLine(rawLines[i]);
    const rowNum = i + 1;
    const code = get(cols, 'codigo').toUpperCase();
    const name = get(cols, 'nombre');
    const area = get(cols, 'area');
    const description = get(cols, 'descripcion');

    if (code.length < 2) errors.push({ row: rowNum, field: 'codigo', message: 'El código de la materia es obligatorio (ej. MAT-7).' });
    if (name.length < 2) errors.push({ row: rowNum, field: 'nombre', message: 'El nombre de la materia es obligatorio.' });
    if (area.length < 2) errors.push({ row: rowNum, field: 'area', message: 'El área es obligatoria.' });
    if (code && seenCodes.has(code)) {
      errors.push({ row: rowNum, field: 'codigo', message: `Código de materia duplicado en el archivo: ${code}.` });
    }
    if (errors.some((e) => e.row === rowNum)) continue;

    seenCodes.add(code);
    rows.push({ rowNumber: rowNum, code, name, area, description });
  }
  return { rows, errors, totalLines: rawLines.length - 1 };
}

