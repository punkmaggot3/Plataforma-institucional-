import { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, Download, Upload } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { AcademicBootstrap, AppUser } from '../types.ts';

type CsvEntity = 'questions' | 'students' | 'teachers' | 'coordinators' | 'courses' | 'subjects';

interface TransferRow {
  id: number;
  studentName: string;
  transferType: string;
  fromCourseCode: string;
  toCourseCode: string;
  reason: string;
  createdAt: string;
}

export function TransfersCsvView({
  bootstrap,
  user,
  onRefreshBootstrap,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  onRefreshBootstrap: () => Promise<void>;
}) {
  const role = normalizeRole(user.role);
  const isRector = role === 'RECTOR';
  const isCoord = role === 'COORDINADOR';

  const [csvType, setCsvType] = useState<CsvEntity>('questions');
  const [csvText, setCsvText] = useState('');
  const [importResult, setImportResult] = useState<{ imported: number; errors: Array<{ row: number; field: string; message: string }>; rejectedAll?: boolean } | null>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  // Coordinator effective scopes (multi-campus & shift aware)
  const myCoordScopes = isCoord
    ? user.coordinatorScopes && user.coordinatorScopes.length > 0
      ? user.coordinatorScopes
      : user.campusId
        ? [{ id: 0, campusId: user.campusId, shift: 'Todas' }]
        : []
    : [];

  const coordCanAccessCourse = (c: AcademicBootstrap['courses'][number]) => {
    if (isRector) return true;
    if (!isCoord) return false;
    return myCoordScopes.some(
      (s) =>
        s.campusId === c.campusId &&
        (s.shift === 'Todas' || s.shift.toLowerCase() === c.shift.toLowerCase())
    );
  };

  // Transfers state & enriched student list
  const [filterCampusId, setFilterCampusId] = useState<number>(0);
  const [filterCourseId, setFilterCourseId] = useState<number>(0);
  const [studentSearch, setStudentSearch] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<number>(0);
  const [toCourseId, setToCourseId] = useState<number>(0);
  const [transferType, setTransferType] = useState<'TRASLADO_CURSO' | 'PROMOCION_GRADO'>('TRASLADO_CURSO');
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<TransferRow[]>([]);

  const activeCampuses = bootstrap.campuses.filter(
    (cm) => cm.active && (isRector || myCoordScopes.some((s) => s.campusId === cm.id))
  );
  const scopedCourses = bootstrap.courses.filter((c) => c.active && coordCanAccessCourse(c));

  const enrichedStudents = bootstrap.users
    .filter((u) => normalizeRole(u.role) === 'ESTUDIANTE' && u.active)
    .map((u) => {
      const enr = bootstrap.enrollments.find((e) => e.studentUserId === u.id && e.status === 'ACTIVA' && e.active);
      const course = enr ? bootstrap.courses.find((c) => c.id === enr.courseId) : null;
      const campusId = course?.campusId ?? u.campusId ?? null;
      const campus = campusId ? bootstrap.campuses.find((cm) => cm.id === campusId) : null;
      const shift = course?.shift ?? u.shift;
      return { user: u, course, campus, campusId, shift };
    })
    .filter((item) => {
      if (isRector) return true;
      if (isCoord) {
        if (item.course) return coordCanAccessCourse(item.course);
        return myCoordScopes.some(
          (s) =>
            s.campusId === item.campusId &&
            (s.shift === 'Todas' || !item.shift || s.shift.toLowerCase() === item.shift.toLowerCase())
        );
      }
      return false;
    });

  const filterCourseOptions = scopedCourses.filter((c) => !filterCampusId || c.campusId === filterCampusId);

  const filteredStudents = enrichedStudents.filter((item) => {
    if (filterCampusId && item.campusId !== filterCampusId) return false;
    if (filterCourseId && item.course?.id !== filterCourseId) return false;
    if (studentSearch.trim()) {
      const q = studentSearch.trim().toLowerCase();
      const hay = `${item.user.fullName} ${item.user.documentNumber} ${item.course?.code ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const selectedStudentEntry = filteredStudents.find((s) => s.user.id === selectedStudentId) ?? null;
  const currentCourse = selectedStudentEntry?.course ?? null;

  // Coordinador can only see destination courses within their assigned campus/shift scopes & same shift as origin course
  const allowedDestCourses = scopedCourses.filter((c) => {
    if (c.id === currentCourse?.id) return false;
    if (isRector) return true;
    if (isCoord) {
      if (currentCourse && c.shift.toLowerCase() !== currentCourse.shift.toLowerCase()) return false;
      return true;
    }
    return false;
  });

  // Sync selectedStudentId whenever filters or bootstrap change
  useEffect(() => {
    if (filteredStudents.length === 0) {
      if (selectedStudentId !== 0) setSelectedStudentId(0);
      return;
    }
    if (!filteredStudents.some((s) => s.user.id === selectedStudentId)) {
      setSelectedStudentId(filteredStudents[0].user.id);
    }
  }, [filteredStudents, selectedStudentId]);

  // Sync toCourseId whenever allowed destination courses change
  useEffect(() => {
    if (allowedDestCourses.length === 0) {
      if (toCourseId !== 0) setToCourseId(0);
      return;
    }
    if (!allowedDestCourses.some((c) => c.id === toCourseId)) {
      setToCourseId(allowedDestCourses[0].id);
    }
  }, [allowedDestCourses, toCourseId]);

  const loadHistory = useCallback(async () => {
    const res = await authFetch('/api/transfers');
    if (res.ok) setHistory(await res.json());
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const downloadAuthenticatedFile = async (url: string, filename: string) => {
    const res = await authFetch(url);
    if (!res.ok) {
      setError('No tienes permisos para descargar este archivo.');
      return;
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result ?? ''));
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleImport = async () => {
    setError('');
    setMsg('');
    setImportResult(null);
    const res = await authFetch(`/api/csv/import/${csvType}`, {
      method: 'POST',
      body: JSON.stringify({ csvText }),
    });
    const json = await res.json();
    setImportResult(json);
    if (res.ok) {
      setMsg(`Importación exitosa: ${json.imported} registro(s) cargados.`);
      setCsvText('');
      await onRefreshBootstrap();
    } else {
      setError('La importación fue rechazada porque se detectaron errores. Corrige las filas indicadas y vuelve a intentar.');
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    if (!selectedStudentId || !toCourseId) {
      setError('Selecciona un estudiante y un curso de destino válido.');
      return;
    }
    const res = await authFetch('/api/transfers', {
      method: 'POST',
      body: JSON.stringify({
        studentUserId: selectedStudentId,
        toCourseId,
        transferType: isRector ? transferType : 'TRASLADO_CURSO',
        reason,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo realizar el traslado.');
      return;
    }
    setMsg('Traslado registrado correctamente y trazabilidad actualizada.');
    setReason('');
    await onRefreshBootstrap();
    void loadHistory();
  };

  const allowedCsvTypes: Array<{ key: CsvEntity; label: string }> = [
    { key: 'questions', label: 'Banco de preguntas (14 col.)' },
    ...(isRector || isCoord ? [{ key: 'students' as CsvEntity, label: 'Estudiantes' }] : []),
    ...(isRector
      ? [
          { key: 'teachers' as CsvEntity, label: 'Docentes' },
          { key: 'coordinators' as CsvEntity, label: 'Coordinadores' },
          { key: 'courses' as CsvEntity, label: 'Cursos' },
          { key: 'subjects' as CsvEntity, label: 'Materias' },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-xs font-medium text-slate-500">
          Validación estricta todo-o-nada · Hash seguro de claves al importar · Exportaciones sin contraseña
        </p>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
          Carga masiva CSV y traslados estudiantiles
        </h1>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">{error}</div>}
      {msg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">{msg}</div>}

      {/* CSV Import / Export */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {allowedCsvTypes.map((t) => (
              <button
                key={t.key}
                onClick={() => {
                  setCsvType(t.key);
                  setImportResult(null);
                  setError('');
                  setMsg('');
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                  csvType === t.key ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => downloadAuthenticatedFile(`/api/csv/template/${csvType}`, `plantilla_${csvType}.csv`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Descargar plantilla
            </button>
            <button
              onClick={() => downloadAuthenticatedFile(`/api/csv/export/${csvType}`, `export_${csvType}.csv`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-3 py-1.5 text-xs font-medium text-[#0A5EB0] hover:bg-[#DDECF9]"
            >
              <Download className="h-3.5 w-3.5" /> Exportar actual
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-3 text-xs">
            <label className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100">
              Seleccionar archivo .CSV
              <input type="file" accept=".csv,text/csv" onChange={handleFileUpload} className="sr-only" />
            </label>
            <span className="text-slate-500">
              {csvType === 'questions'
                ? 'Orden exacto: grado, area, dba, competencia, componente_eje, nivel, evidencia, contexto, pregunta, opcion_a, opcion_b, opcion_c, opcion_d, respuesta_correcta'
                : csvType === 'students'
                  ? 'Columnas: nombres, apellidos, documento, grado, curso, sede, jornada, clave'
                  : csvType === 'teachers'
                    ? 'Columnas: nombres, apellidos, documento, clave, curso_asignado (opcional), sede, jornada'
                    : csvType === 'coordinators'
                      ? 'Columnas: nombres, apellidos, documento, clave, sede'
                      : csvType === 'courses'
                        ? 'Columnas: sede, grado, codigo, nombre, jornada, anio_academico, capacidad'
                        : 'Columnas: codigo, nombre, area, descripcion'}
            </span>
          </div>

          <textarea
            rows={6}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="Pega aquí el contenido del CSV o selecciona un archivo..."
            className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs focus:border-[#0A5EB0] focus:outline-none"
          />

          <button
            onClick={handleImport}
            disabled={!csvText.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" /> Validar e importar registros
          </button>
        </div>

        {importResult && importResult.errors.length > 0 && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 space-y-2">
            <div className="text-xs font-semibold text-red-900">
              Errores detectados ({importResult.errors.length}) — No se cargó ningún registro inválido:
            </div>
            <ul className="max-h-48 overflow-y-auto space-y-1 text-xs text-red-800">
              {importResult.errors.map((err, i) => (
                <li key={i}>
                  <span className="font-mono font-semibold">Fila {err.row}</span> [{err.field}]: {err.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Transfers (Rector: course + shift + promotion; Coordinador: course within same campus & shift) */}
      {(isRector || isCoord) && (
        <div className="rounded-lg border border-slate-200 bg-white p-6 space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Traslados estudiantiles
            </h2>
            <p className="text-xs text-slate-500">
              {isRector
                ? 'Como Rector puedes trasladar estudiantes de curso, jornada, sede y promoverlos de grado.'
                : 'Como Coordinador puedes trasladar estudiantes de curso dentro de tu sede y jornada actual.'}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Filtrar por sede</label>
              <select
                value={filterCampusId}
                onChange={(e) => {
                  setFilterCampusId(Number(e.target.value));
                  setFilterCourseId(0);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value={0}>Todas mis sedes ({activeCampuses.length})</option>
                {activeCampuses.map((cm) => {
                  const count = enrichedStudents.filter((s) => s.campusId === cm.id).length;
                  return (
                    <option key={cm.id} value={cm.id}>
                      {cm.name} ({count} est.)
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Filtrar por curso de origen</label>
              <select
                value={filterCourseId}
                onChange={(e) => setFilterCourseId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value={0}>Todos los cursos ({filterCourseOptions.length})</option>
                {filterCourseOptions.map((c) => {
                  const cm = bootstrap.campuses.find((x) => x.id === c.campusId);
                  const count = enrichedStudents.filter((s) => s.course?.id === c.id).length;
                  return (
                    <option key={c.id} value={c.id}>
                      Curso {c.code} · {cm?.name ?? 'Sede'} · {c.shift} ({count} est.)
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Buscar estudiante</label>
              <input
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                placeholder="Nombre, apellido o documento..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          {selectedStudentEntry && (
            <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-3.5 py-2 text-xs text-[#1A2B6D]">
              Origen actual de <strong>{selectedStudentEntry.user.fullName}</strong> (Doc. {selectedStudentEntry.user.documentNumber}):{' '}
              <span className="font-semibold">
                {selectedStudentEntry.campus?.name ?? 'Sin sede'} ·{' '}
                {selectedStudentEntry.course ? `Curso ${selectedStudentEntry.course.code}` : 'Sin matrícula activa'} ·{' '}
                Jornada {selectedStudentEntry.shift || '—'}
              </span>
            </div>
          )}

          {filteredStudents.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-5 text-center text-xs text-slate-600">
              No se encontraron estudiantes activos en la sede, curso o búsqueda seleccionada.
            </div>
          ) : (
            <form onSubmit={handleTransfer} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1 text-[11px] font-medium text-slate-600">
                <span>Estudiante ({filteredStudents.length})</span>
                <select
                  value={selectedStudentId}
                  onChange={(e) => setSelectedStudentId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900"
                >
                  {filteredStudents.map((s) => (
                    <option key={s.user.id} value={s.user.id}>
                      {s.user.fullName} — {s.course ? `Curso ${s.course.code}` : 'Sin curso'} ({s.campus?.name ?? 'Sede'} · {s.shift})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] font-medium text-slate-600">
                <span>Curso de destino ({allowedDestCourses.length})</span>
                <select
                  value={toCourseId}
                  onChange={(e) => setToCourseId(Number(e.target.value))}
                  disabled={allowedDestCourses.length === 0}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 disabled:bg-slate-100"
                >
                  {allowedDestCourses.length === 0 && (
                    <option value={0}>No hay otros cursos disponibles en esta jornada</option>
                  )}
                  {allowedDestCourses.map((c) => {
                    const cm = bootstrap.campuses.find((x) => x.id === c.campusId);
                    return (
                      <option key={c.id} value={c.id}>
                        Curso {c.code} · {cm?.name ?? 'Sede'} ({c.shift})
                      </option>
                    );
                  })}
                </select>
              </label>
              {isRector && (
                <label className="space-y-1 text-[11px] font-medium text-slate-600">
                  <span>Tipo de movimiento</span>
                  <select
                    value={transferType}
                    onChange={(e) => setTransferType(e.target.value as typeof transferType)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900"
                  >
                    <option value="TRASLADO_CURSO">Traslado de curso / jornada / sede</option>
                    <option value="PROMOCION_GRADO">Promoción de grado</option>
                  </select>
                </label>
              )}
              <label className="space-y-1 text-[11px] font-medium text-slate-600">
                <span>Motivo del traslado</span>
                <input
                  required
                  minLength={5}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ej. Reubicación solicitada por acudiente"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </label>
              <button
                type="submit"
                disabled={!selectedStudentId || !toCourseId}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1A2B6D] px-4 py-2 text-xs font-medium text-white hover:opacity-95 disabled:opacity-50 lg:w-fit"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" /> Ejecutar traslado
              </button>
            </form>
          )}

          <div className="overflow-x-auto pt-2">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2">Estudiante</th>
                  <th className="px-3 py-2">Tipo</th>
                  <th className="px-3 py-2">Origen → Destino</th>
                  <th className="px-3 py-2">Motivo</th>
                  <th className="px-3 py-2 text-right">Fecha</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.slice(0, 10).map((t) => (
                  <tr key={t.id}>
                    <td className="px-3 py-2 font-medium text-slate-900">{t.studentName}</td>
                    <td className="px-3 py-2">{t.transferType.replaceAll('_', ' ')}</td>
                    <td className="px-3 py-2 font-mono">{t.fromCourseCode} → {t.toCourseCode}</td>
                    <td className="px-3 py-2 text-slate-600">{t.reason}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-500">{new Date(t.createdAt).toLocaleDateString('es-CO')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
