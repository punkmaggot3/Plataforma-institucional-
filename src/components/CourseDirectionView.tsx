import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardCheck,
  Download,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { AcademicBootstrap, AppUser } from '../types.ts';

interface ConsolidatedSubject {
  assignmentId: number;
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  area: string;
  teacherName: string;
  average: number | null;
  passingCount: number;
  failingCount: number;
  gradedCount: number;
}

interface ConsolidatedStudent {
  studentId: number;
  fullName: string;
  documentNumber: string;
  email: string;
  gradesByAssignment: Record<
    number,
    {
      finalGrade: number | null;
      procedural: number | null;
      attitudinal: number | null;
      performanceLevel: string;
      isPassing: boolean | null;
    }
  >;
  overallAverage: number | null;
  subjectsGraded: number;
  subjectsPassed: number;
  subjectsFailed: number;
  overallLevel: string;
  status: 'APROBADO' | 'EN_RIESGO' | 'REPROBADO' | 'PENDIENTE';
}

interface ConsolidatedReport {
  course: {
    id: number;
    code: string;
    name: string;
    shift: string;
    academicYear: number;
    campusId: number;
    campusName: string;
    gradeId: number;
    gradeCode: string;
    directorName: string | null;
    directorDocument: string | null;
  };
  period: {
    id: number;
    name: string;
    periodNumber: number;
    academicYear: number;
  };
  model: {
    name: string;
    scaleMin: number;
    scaleMax: number;
    passThreshold: number;
    proceduralWeightPercent: number;
    attitudinalWeightPercent: number;
  };
  subjects: ConsolidatedSubject[];
  students: ConsolidatedStudent[];
  summary: {
    totalStudents: number;
    courseAverage: number | null;
    approvedCount: number;
    atRiskCount: number;
    failedCount: number;
    pendingCount: number;
    approvalRate: number;
    bestStudent: { fullName: string; average: number } | null;
    lowestSubject: { subjectName: string; area: string; average: number } | null;
  };
}

type StatusFilter = 'ALL' | 'APROBADO' | 'EN_RIESGO' | 'REPROBADO' | 'PENDIENTE';

const INSIGNIA_URL = '/assets/aistudio/Logo_IE_010510b1.jpg';

const STATUS_META: Record<
  ConsolidatedStudent['status'],
  { label: string; badgeClass: string }
> = {
  APROBADO: { label: 'Aprobado', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  EN_RIESGO: { label: 'En riesgo', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  REPROBADO: { label: 'Reprobado', badgeClass: 'bg-red-50 text-red-700 border-red-200' },
  PENDIENTE: { label: 'Sin notas', badgeClass: 'bg-slate-100 text-slate-600 border-slate-200' },
};

function fmtGrade(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toFixed(2);
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

async function loadLogoDataUrl(): Promise<string | null> {
  try {
    const res = await fetch(INSIGNIA_URL);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function CourseDirectionView({
  bootstrap,
  user,
  selectedPeriodId,
  onNavigate,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  selectedPeriodId: number;
  onNavigate?: (tab: string) => void;
}) {
  const role = normalizeRole(user.role);
  const isTeacher = role === 'DOCENTE';
  const isCoord = role === 'COORDINADOR';

  const selectableCourses = useMemo(() => {
    return bootstrap.courses
      .filter((c) => {
        if (!c.active) return false;
        if (isTeacher) return c.id === user.assignedCourseId;
        if (isCoord) return !user.campusId || c.campusId === user.campusId;
        return true;
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'es', { numeric: true }));
  }, [bootstrap.courses, isTeacher, isCoord, user.assignedCourseId, user.campusId]);

  const [selectedCourseId, setSelectedCourseId] = useState<number>(() => {
    if (isTeacher) return user.assignedCourseId ?? 0;
    return selectableCourses[0]?.id ?? 0;
  });
  const [periodId, setPeriodId] = useState<number>(selectedPeriodId || bootstrap.periods[0]?.id || 0);
  const [report, setReport] = useState<ConsolidatedReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exportingPdf, setExportingPdf] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

  useEffect(() => {
    if (selectedPeriodId) setPeriodId(selectedPeriodId);
  }, [selectedPeriodId]);

  useEffect(() => {
    if (isTeacher) {
      setSelectedCourseId(user.assignedCourseId ?? 0);
    } else if (!selectableCourses.some((c) => c.id === selectedCourseId)) {
      setSelectedCourseId(selectableCourses[0]?.id ?? 0);
    }
  }, [isTeacher, user.assignedCourseId, selectableCourses, selectedCourseId]);

  const fetchReport = useCallback(async () => {
    if (!selectedCourseId || !periodId) {
      setReport(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(
        `/api/academic/courses/${selectedCourseId}/consolidated-status?periodId=${periodId}`
      );
      const json = await res.json();
      if (!res.ok) {
        setReport(null);
        setError(json.error || 'No se pudo cargar el consolidado académico del curso.');
        return;
      }
      setReport(json as ConsolidatedReport);
    } catch {
      setError('Error de conexión al consultar el estado académico del curso.');
    } finally {
      setLoading(false);
    }
  }, [selectedCourseId, periodId]);

  useEffect(() => {
    void fetchReport();
  }, [fetchReport]);

  const filteredStudents = useMemo(() => {
    if (!report) return [];
    const tokens = normalizeText(searchQuery).split(/\s+/).filter(Boolean);
    return report.students.filter((st) => {
      if (statusFilter !== 'ALL' && st.status !== statusFilter) return false;
      if (tokens.length > 0) {
        const hay = normalizeText(`${st.fullName} ${st.documentNumber} ${st.overallLevel}`);
        if (!tokens.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [report, searchQuery, statusFilter]);

  const handleExportPdf = async () => {
    if (!report) return;
    setExportingPdf(true);
    setError('');
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'letter' });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();

      // Top institutional accent bar
      doc.setFillColor(10, 94, 176); // #0A5EB0
      doc.rect(0, 0, pageW, 6, 'F');
      doc.setFillColor(245, 196, 0); // #F5C400
      doc.rect(0, 6, pageW, 1.5, 'F');

      // Logo
      const logoData = await loadLogoDataUrl();
      if (logoData) {
        doc.addImage(logoData, 'JPEG', 12, 11, 18, 18);
      }

      const headerX = logoData ? 34 : 12;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(26, 43, 109); // #1A2B6D
      doc.text('INSTITUCIÓN EDUCATIVA TÉCNICA GABRIELA MISTRAL', headerX, 17);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(71, 85, 105);
      doc.text('Melgar, Tolima · DANE 173449000031 · Decreto 1290 de 2009 / SIEE', headerX, 22);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(10, 94, 176);
      doc.text('INFORME CONSOLIDADO DE ESTADO ACADÉMICO — TODAS LAS ÁREAS', headerX, 27.5);

      const generatedAt = new Date().toLocaleString('es-CO', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(`Generado: ${generatedAt}`, pageW - 12, 16, { align: 'right' });
      doc.text(`Escala: ${report.model.scaleMin.toFixed(1)} – ${report.model.scaleMax.toFixed(1)} (Aprueba ≥ ${report.model.passThreshold.toFixed(1)})`, pageW - 12, 20.5, { align: 'right' });
      doc.text(`Ponderación: ${report.model.proceduralWeightPercent}% Proc. / ${report.model.attitudinalWeightPercent}% Act.`, pageW - 12, 25, { align: 'right' });

      // Course metadata strip
      doc.setFillColor(237, 245, 252); // #EDF5FC
      doc.setDrawColor(198, 220, 242); // #C6DCF2
      doc.roundedRect(12, 32, pageW - 24, 13, 1.5, 1.5, 'FD');

      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      const col1X = 16;
      const col2X = 88;
      const col3X = 158;
      const col4X = 212;

      doc.setFont('helvetica', 'bold');
      doc.text('Curso:', col1X, 37.2);
      doc.setFont('helvetica', 'normal');
      doc.text(`${report.course.code} — ${report.course.name}`, col1X + 12, 37.2);

      doc.setFont('helvetica', 'bold');
      doc.text('Sede:', col1X, 42);
      doc.setFont('helvetica', 'normal');
      doc.text(`${report.course.campusName}`, col1X + 12, 42);

      doc.setFont('helvetica', 'bold');
      doc.text('Jornada:', col2X, 37.2);
      doc.setFont('helvetica', 'normal');
      doc.text(`${report.course.shift}`, col2X + 15, 37.2);

      doc.setFont('helvetica', 'bold');
      doc.text('Periodo:', col2X, 42);
      doc.setFont('helvetica', 'normal');
      doc.text(`${report.period.name} ${report.period.academicYear}`, col2X + 15, 42);

      doc.setFont('helvetica', 'bold');
      doc.text('Director(a):', col3X, 37.2);
      doc.setFont('helvetica', 'normal');
      doc.text(report.course.directorName || 'Sin asignar', col3X + 19, 37.2);

      doc.setFont('helvetica', 'bold');
      doc.text('Grado:', col3X, 42);
      doc.setFont('helvetica', 'normal');
      doc.text(`${report.course.gradeCode}°`, col3X + 19, 42);

      doc.setFont('helvetica', 'bold');
      doc.text('Estudiantes:', col4X, 37.2);
      doc.setFont('helvetica', 'normal');
      doc.text(`${report.summary.totalStudents}`, col4X + 21, 37.2);

      doc.setFont('helvetica', 'bold');
      doc.text('Promedio:', col4X, 42);
      doc.setFont('helvetica', 'normal');
      doc.text(
        `${fmtGrade(report.summary.courseAverage)}  (${report.summary.approvalRate}% apr.)`,
        col4X + 21,
        42
      );

      // Build main matrix table
      const subjectHeaders = report.subjects.map((s) =>
        s.subjectName.length > 14 ? `${s.subjectName.slice(0, 12)}…` : s.subjectName
      );
      const head = [['#', 'Estudiante', 'Documento', ...subjectHeaders, 'Prom.', 'Perd.', 'Desempeño', 'Estado']];

      const body = filteredStudents.map((st, idx) => {
        const subjectCells = report.subjects.map((s) =>
          fmtGrade(st.gradesByAssignment[s.assignmentId]?.finalGrade)
        );
        return [
          String(idx + 1),
          st.fullName,
          st.documentNumber || '—',
          ...subjectCells,
          fmtGrade(st.overallAverage),
          st.subjectsGraded > 0 ? String(st.subjectsFailed) : '—',
          st.overallLevel,
          STATUS_META[st.status].label,
        ];
      });

      // Footer row with per-area averages
      const foot = [
        [
          '',
          'PROMEDIO DEL CURSO POR ÁREA',
          '',
          ...report.subjects.map((s) => fmtGrade(s.average)),
          fmtGrade(report.summary.courseAverage),
          String(report.summary.atRiskCount + report.summary.failedCount),
          '',
          `${report.summary.approvalRate}% apr.`,
        ],
      ];

      const subjectStartCol = 3;
      const subjectEndCol = subjectStartCol + report.subjects.length - 1;
      const avgCol = subjectEndCol + 1;
      const failedCol = subjectEndCol + 2;
      const statusCol = subjectEndCol + 4;
      const threshold = report.model.passThreshold;

      autoTable(doc, {
        startY: 49,
        head,
        body,
        foot,
        theme: 'grid',
        margin: { left: 12, right: 12, bottom: 20 },
        styles: {
          font: 'helvetica',
          fontSize: report.subjects.length > 7 ? 6.4 : 7.2,
          cellPadding: 1.8,
          textColor: [30, 41, 59],
          lineColor: [226, 232, 240],
          lineWidth: 0.2,
          valign: 'middle',
        },
        headStyles: {
          fillColor: [26, 43, 109], // #1A2B6D
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          halign: 'center',
        },
        footStyles: {
          fillColor: [237, 245, 252],
          textColor: [26, 43, 109],
          fontStyle: 'bold',
          halign: 'center',
        },
        columnStyles: {
          0: { halign: 'center', cellWidth: 7 },
          1: { halign: 'left', cellWidth: 46 },
          2: { halign: 'center', cellWidth: 22 },
          [avgCol]: { halign: 'center', fontStyle: 'bold' },
          [failedCol]: { halign: 'center' },
          [statusCol]: { halign: 'center', fontStyle: 'bold' },
        },
        didParseCell: (data) => {
          if (data.section === 'body') {
            if (data.column.index >= subjectStartCol && data.column.index <= subjectEndCol) {
              data.cell.styles.halign = 'center';
              const num = Number.parseFloat(String(data.cell.raw));
              if (!Number.isNaN(num)) {
                if (num < threshold) {
                  data.cell.styles.fillColor = [254, 242, 242];
                  data.cell.styles.textColor = [185, 28, 28];
                  data.cell.styles.fontStyle = 'bold';
                } else if (num >= 4.6) {
                  data.cell.styles.textColor = [4, 120, 87];
                }
              }
            }
            if (data.column.index === avgCol) {
              const num = Number.parseFloat(String(data.cell.raw));
              if (!Number.isNaN(num) && num < threshold) {
                data.cell.styles.textColor = [185, 28, 28];
              }
            }
            if (data.column.index === statusCol) {
              const raw = String(data.cell.raw);
              if (raw === 'Aprobado') data.cell.styles.textColor = [4, 120, 87];
              else if (raw === 'En riesgo') data.cell.styles.textColor = [180, 83, 9];
              else if (raw === 'Reprobado') data.cell.styles.textColor = [185, 28, 28];
            }
          }
        },
      });

      // Summary table per area
      const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 120;
      const startSummaryY = finalY + 7 > pageH - 52 ? (doc.addPage(), 16) : finalY + 7;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(26, 43, 109);
      doc.text('Resumen de desempeño por área / asignatura', 12, startSummaryY);

      autoTable(doc, {
        startY: startSummaryY + 2.5,
        head: [['Código', 'Asignatura', 'Área', 'Docente titular', 'Promedio', 'Aprobados', 'Reprobados', 'Calificados']],
        body: report.subjects.map((s) => [
          s.subjectCode,
          s.subjectName,
          s.area,
          s.teacherName,
          fmtGrade(s.average),
          String(s.passingCount),
          String(s.failingCount),
          String(s.gradedCount),
        ]),
        theme: 'striped',
        margin: { left: 12, right: 12, bottom: 24 },
        styles: { font: 'helvetica', fontSize: 7.2, cellPadding: 1.7, textColor: [30, 41, 59] },
        headStyles: { fillColor: [10, 94, 176], textColor: [255, 255, 255], fontStyle: 'bold' },
        columnStyles: {
          4: { halign: 'center', fontStyle: 'bold' },
          5: { halign: 'center' },
          6: { halign: 'center' },
          7: { halign: 'center' },
        },
      });

      // Signature block at bottom of last page
      const sigY = Math.min(
        pageH - 18,
        ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startSummaryY + 30) + 16
      );
      const drawSig = (x: number, label: string, sub: string) => {
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.3);
        doc.line(x, sigY, x + 72, sigY);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(30, 41, 59);
        doc.text(label, x + 36, sigY + 4, { align: 'center' });
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        doc.setTextColor(100, 116, 139);
        doc.text(sub, x + 36, sigY + 7.5, { align: 'center' });
      };

      drawSig(34, report.course.directorName || 'Director(a) de curso', `Dirección de curso ${report.course.code}`);
      drawSig(pageW - 106, 'Coordinación Académica / Rectoría', 'I.E.T. Gabriela Mistral · Melgar, Tolima');

      // Page numbers footer
      const pageCount = doc.getNumberOfPages();
      for (let p = 1; p <= pageCount; p += 1) {
        doc.setPage(p);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        doc.setTextColor(148, 163, 184);
        doc.text(
          `Escala Decreto 1290: Bajo (< ${report.model.passThreshold.toFixed(1)}) · Básico (${report.model.passThreshold.toFixed(1)}–3.9) · Alto (4.0–4.5) · Superior (4.6–5.0)   |   Página ${p} de ${pageCount}`,
          pageW / 2,
          pageH - 5,
          { align: 'center' }
        );
      }

      const filename = `estado_academico_curso_${report.course.code}_P${report.period.periodNumber}_${report.period.academicYear}.pdf`;
      doc.save(filename);
    } catch {
      setError('No se pudo generar el archivo PDF. Intenta nuevamente.');
    } finally {
      setExportingPdf(false);
    }
  };

  // Empty state for teacher without directed course assigned
  if (isTeacher && !user.assignedCourseId) {
    return (
      <div className="space-y-6">
        <div className="border-b border-slate-200 pb-5">
          <p className="text-xs font-medium text-slate-500">
            Seguimiento integral del curso a cargo (todas las áreas)
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
            Dirección de curso
          </h1>
        </div>

        <div className="mx-auto max-w-xl rounded-xl border border-[#C6DCF2] bg-[#EDF5FC] p-8 text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-white text-[#0A5EB0] shadow-sm">
            <ClipboardCheck className="h-6 w-6" />
          </div>
          <h2 className="font-display text-lg font-semibold text-[#1A2B6D]">
            Sin dirección de curso asignada
          </h2>
          <p className="text-xs leading-relaxed text-slate-600">
            Actualmente no tienes ningún curso asignado bajo tu dirección. La dirección de curso es opcional: puedes continuar gestionando tus materias asignadas en <strong className="text-slate-800">Planilla SIEE</strong> y <strong className="text-slate-800">Convivencia</strong>. Si requieres acceso al consolidado de todas las áreas de un curso, solicita al Rector que te asigne como director(a) desde <em>Gestión institucional → Usuarios</em>.
          </p>
          {onNavigate && (
            <button
              onClick={() => onNavigate('gradebook')}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
            >
              Ir a mi Planilla SIEE
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <p className="text-xs font-medium text-slate-500">
            {isTeacher
              ? 'Estado académico consolidado de tu curso dirigido en todas las áreas'
              : 'Consulta consolidada por curso y todas las áreas evaluadas'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
            Dirección de curso {report ? `· ${report.course.code}` : ''}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isTeacher && selectableCourses.length > 0 && (
            <select
              value={selectedCourseId}
              onChange={(e) => setSelectedCourseId(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
            >
              {selectableCourses.map((c) => (
                <option key={c.id} value={c.id}>
                  Curso {c.code} — {c.name} ({c.shift})
                </option>
              ))}
            </select>
          )}
          <select
            value={periodId}
            onChange={(e) => setPeriodId(Number(e.target.value))}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
          >
            {bootstrap.periods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.academicYear}
              </option>
            ))}
          </select>
          <button
            onClick={() => void fetchReport()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
          <button
            onClick={handleExportPdf}
            disabled={!report || loading || exportingPdf}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exportingPdf ? 'Generando PDF...' : 'Exportar PDF'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {!loading && selectableCourses.length === 0 && !isTeacher && (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
          No hay cursos activos disponibles en tu alcance.
        </div>
      )}

      {loading && !report && (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Calculando estado académico consolidado de todas las áreas...
        </div>
      )}

      {report && (
        <>
          {/* Course Metadata Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-4 py-3 text-xs text-[#1A2B6D]">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <span><strong>Curso:</strong> {report.course.code} — {report.course.name}</span>
              <span><strong>Sede:</strong> {report.course.campusName}</span>
              <span><strong>Jornada:</strong> {report.course.shift}</span>
              <span><strong>Director(a):</strong> {report.course.directorName || 'Sin asignar'}</span>
            </div>
            <span className="font-mono text-[11px] text-slate-600">
              {report.model.proceduralWeightPercent}% Proc. / {report.model.attitudinalWeightPercent}% Act. · Aprueba ≥ {report.model.passThreshold.toFixed(1)}
            </span>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Estudiantes activos</span>
                <Users className="h-4 w-4 text-[#0A5EB0]" />
              </div>
              <div className="mt-1.5 font-display text-2xl font-semibold text-slate-900">
                {report.summary.totalStudents}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {report.subjects.length} área(s) / asignatura(s)
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Promedio del curso</span>
                <Award className="h-4 w-4 text-[#1A2B6D]" />
              </div>
              <div className="mt-1.5 font-display text-2xl font-semibold text-slate-900">
                {fmtGrade(report.summary.courseAverage)}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-slate-500">
                {report.summary.bestStudent
                  ? `Destacado: ${report.summary.bestStudent.fullName.split(' ')[0]} (${fmtGrade(report.summary.bestStudent.average)})`
                  : 'Sin notas consolidadas'}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Aprobación total</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="mt-1.5 font-display text-2xl font-semibold text-emerald-700">
                {report.summary.approvalRate}%
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {report.summary.approvedCount} sin áreas perdidas
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Con áreas perdidas</span>
                <AlertTriangle className="h-4 w-4 text-amber-600" />
              </div>
              <div className="mt-1.5 font-display text-2xl font-semibold text-amber-700">
                {report.summary.atRiskCount + report.summary.failedCount}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-slate-500">
                {report.summary.lowestSubject
                  ? `Foco: ${report.summary.lowestSubject.subjectName} (${fmtGrade(report.summary.lowestSubject.average)})`
                  : 'Todas al día'}
              </div>
            </div>
          </div>

          {/* Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar estudiante por nombre o documento..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-8 pr-3 text-xs focus:border-[#0A5EB0] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'ALL', label: `Todos (${report.students.length})` },
                  { key: 'APROBADO', label: `Aprobados (${report.summary.approvedCount})` },
                  { key: 'EN_RIESGO', label: `En riesgo (${report.summary.atRiskCount})` },
                  { key: 'REPROBADO', label: `Reprobados (${report.summary.failedCount})` },
                  { key: 'PENDIENTE', label: `Sin notas (${report.summary.pendingCount})` },
                ] as const
              ).map((item) => (
                <button
                  key={item.key}
                  onClick={() => setStatusFilter(item.key)}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                    statusFilter === item.key
                      ? 'bg-[#0A5EB0] text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Consolidated Multi-Area Matrix */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Sábana consolidada por áreas ({filteredStudents.length} estudiante{filteredStudents.length === 1 ? '' : 's'})
              </h2>
              <span className="text-[11px] text-slate-500">
                Escala Decreto 1290 · {report.period.name} {report.period.academicYear}
              </span>
            </div>

            {report.subjects.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Este curso aún no tiene asignaturas asignadas con docentes.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="sticky left-0 z-10 bg-slate-50 px-4 py-3 font-semibold">#</th>
                      <th className="sticky left-8 z-10 bg-slate-50 px-3 py-3 font-semibold min-w-[200px]">
                        Estudiante
                      </th>
                      <th className="px-3 py-3 font-semibold">Documento</th>
                      {report.subjects.map((sub) => (
                        <th key={sub.assignmentId} className="px-3 py-3 text-center font-semibold min-w-[100px]">
                          <div className="text-[#1A2B6D]">{sub.subjectName}</div>
                          <div className="font-normal text-[10px] text-slate-500">{sub.area}</div>
                        </th>
                      ))}
                      <th className="px-3 py-3 text-center font-semibold bg-[#EDF5FC] text-[#1A2B6D]">
                        Promedio
                      </th>
                      <th className="px-3 py-3 text-center font-semibold">Perdidas</th>
                      <th className="px-3 py-3 text-center font-semibold">Desempeño</th>
                      <th className="px-4 py-3 text-center font-semibold">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredStudents.map((st, idx) => {
                      const stMeta = STATUS_META[st.status];
                      return (
                        <tr key={st.studentId} className="hover:bg-slate-50/80">
                          <td className="sticky left-0 z-10 bg-white px-4 py-2.5 font-mono text-slate-400">
                            {idx + 1}
                          </td>
                          <td className="sticky left-8 z-10 bg-white px-3 py-2.5 font-medium text-slate-900">
                            {st.fullName}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-500">{st.documentNumber || '—'}</td>
                          {report.subjects.map((sub) => {
                            const g = st.gradesByAssignment[sub.assignmentId];
                            const val = g?.finalGrade ?? null;
                            const isFail = val !== null && val < report.model.passThreshold;
                            const isHigh = val !== null && val >= 4.6;
                            return (
                              <td
                                key={sub.assignmentId}
                                title={
                                  val !== null
                                    ? `Proc.: ${fmtGrade(g.procedural)} · Act.: ${fmtGrade(g.attitudinal)} · ${g.performanceLevel}`
                                    : 'Sin notas registradas'
                                }
                                className={`px-3 py-2.5 text-center font-mono ${
                                  isFail
                                    ? 'bg-red-50/70 font-semibold text-red-700'
                                    : isHigh
                                      ? 'font-semibold text-emerald-700'
                                      : 'text-slate-700'
                                }`}
                              >
                                {fmtGrade(val)}
                              </td>
                            );
                          })}
                          <td
                            className={`px-3 py-2.5 text-center font-mono font-semibold bg-[#EDF5FC]/60 ${
                              st.overallAverage !== null && st.overallAverage < report.model.passThreshold
                                ? 'text-red-700'
                                : 'text-[#1A2B6D]'
                            }`}
                          >
                            {fmtGrade(st.overallAverage)}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono text-slate-700">
                            {st.subjectsGraded > 0 ? (
                              <span className={st.subjectsFailed > 0 ? 'font-semibold text-red-700' : 'text-emerald-700'}>
                                {st.subjectsFailed}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center text-slate-600">{st.overallLevel}</td>
                          <td className="px-4 py-2.5 text-center">
                            <span
                              className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${stMeta.badgeClass}`}
                            >
                              {stMeta.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredStudents.length === 0 && (
                      <tr>
                        <td
                          colSpan={report.subjects.length + 7}
                          className="px-5 py-8 text-center text-xs text-slate-500"
                        >
                          No se encontraron estudiantes con los filtros seleccionados.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot className="border-t-2 border-slate-200 bg-[#EDF5FC] text-xs font-semibold text-[#1A2B6D]">
                    <tr>
                      <td className="sticky left-0 z-10 bg-[#EDF5FC] px-4 py-2.5" />
                      <td className="sticky left-8 z-10 bg-[#EDF5FC] px-3 py-2.5">
                        Promedio del curso por área
                      </td>
                      <td className="px-3 py-2.5" />
                      {report.subjects.map((sub) => (
                        <td
                          key={sub.assignmentId}
                          className={`px-3 py-2.5 text-center font-mono ${
                            sub.average !== null && sub.average < report.model.passThreshold
                              ? 'text-red-700'
                              : ''
                          }`}
                        >
                          {fmtGrade(sub.average)}
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-center font-mono">
                        {fmtGrade(report.summary.courseAverage)}
                      </td>
                      <td className="px-3 py-2.5 text-center font-mono text-amber-800">
                        {report.summary.atRiskCount + report.summary.failedCount}
                      </td>
                      <td className="px-3 py-2.5 text-center">—</td>
                      <td className="px-4 py-2.5 text-center font-mono">
                        {report.summary.approvalRate}% apr.
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* Per-area breakdown */}
          {report.subjects.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Desempeño por área y docente titular
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {report.subjects.map((sub) => {
                  const pct =
                    sub.gradedCount > 0 ? Math.round((sub.passingCount / sub.gradedCount) * 100) : null;
                  const low = sub.average !== null && sub.average < report.model.passThreshold;
                  return (
                    <div
                      key={sub.assignmentId}
                      className={`rounded-lg border p-3.5 space-y-1.5 ${
                        low ? 'border-red-200 bg-red-50/40' : 'border-slate-200 bg-slate-50/40'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-slate-900">{sub.subjectName}</div>
                          <div className="text-[11px] text-slate-500">{sub.area} · {sub.teacherName}</div>
                        </div>
                        <span className={`font-mono text-sm font-bold ${low ? 'text-red-700' : 'text-[#0A5EB0]'}`}>
                          {fmtGrade(sub.average)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-600 pt-1 border-t border-slate-200/70">
                        <span>Aprobados: <strong className="text-emerald-700">{sub.passingCount}</strong></span>
                        <span>Reprobados: <strong className="text-red-700">{sub.failingCount}</strong></span>
                        <span>{pct !== null ? `${pct}%` : 'Sin notas'}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
