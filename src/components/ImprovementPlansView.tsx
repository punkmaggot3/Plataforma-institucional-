import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bold,
  BookMarked,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Edit3,
  Eye,
  FileText,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Paperclip,
  Plus,
  Trash2,
  Type,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  compressImageFileToDataUrl,
  fetchUrlAsDataUrl,
  readAttachmentFileToDataUrl,
  readPdfFileToDataUrl,
  triggerDataUrlDownload,
} from '../lib/media.ts';
import { normalizeRole } from '../shared/grading.ts';
import type { ImprovementBlock, ImprovementBlockType, RecoveryMoment } from '../shared/media.ts';
import type {
  AcademicBootstrap,
  AppUser,
  EligibleStudentImprovementRow,
  ImprovementDeadlineRow,
  ImprovementPlanRow,
} from '../types.ts';

const INSIGNIA_URL = '/assets/aistudio/Logo_IE_010510b1.jpg';

/**
 * Safely renders minimal inline formatting (**bold** and *italic*) as React JSX nodes.
 * Zero dangerouslySetInnerHTML usage.
 */
function renderInlineFormatted(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++} className="font-semibold text-slate-900">{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++} className="italic">{token.slice(1, -1)}</em>);
    } else {
      parts.push(token);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function stripInlineMarkers(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1');
}

function SafeBlocksPreview({ blocks }: { blocks: ImprovementBlock[] }) {
  if (!blocks || blocks.length === 0) {
    return <p className="text-xs italic text-slate-500">Sin bloques de contenido registrados.</p>;
  }
  return (
    <div className="space-y-3 text-sm text-slate-800">
      {blocks.map((b) => {
        if (b.type === 'heading') {
          return (
            <h4 key={b.id} className="border-b border-[#C6DCF2] pb-1 font-display text-base font-semibold text-[#1A2B6D]">
              {renderInlineFormatted(b.content || '')}
            </h4>
          );
        }
        if (b.type === 'paragraph') {
          return (
            <p key={b.id} className="whitespace-pre-line text-xs leading-relaxed text-slate-700">
              {renderInlineFormatted(b.content || '')}
            </p>
          );
        }
        if (b.type === 'bullets') {
          return (
            <ul key={b.id} className="list-disc space-y-1 pl-5 text-xs text-slate-700">
              {(b.items || []).filter((i) => i.trim()).map((item, idx) => (
                <li key={idx}>{renderInlineFormatted(item)}</li>
              ))}
            </ul>
          );
        }
        if (b.type === 'numbered') {
          return (
            <ol key={b.id} className="list-decimal space-y-1 pl-5 text-xs text-slate-700">
              {(b.items || []).filter((i) => i.trim()).map((item, idx) => (
                <li key={idx}>{renderInlineFormatted(item)}</li>
              ))}
            </ol>
          );
        }
        if (b.type === 'image' && b.imageDataUrl) {
          return (
            <figure key={b.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-center">
              <img
                src={b.imageDataUrl}
                alt={b.caption || 'Imagen del plan de mejoramiento'}
                className="mx-auto max-h-80 rounded object-contain"
              />
              {b.caption && (
                <figcaption className="mt-1.5 text-[11px] text-slate-600">{b.caption}</figcaption>
              )}
            </figure>
          );
        }
        return null;
      })}
    </div>
  );
}

function confirmationBadge(status: 'PENDIENTE' | 'CONFIRMADA' | 'OBJETADA') {
  if (status === 'CONFIRMADA') {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
        <CheckCircle2 className="h-3 w-3" /> Confirmada
      </span>
    );
  }
  if (status === 'OBJETADA') {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-800">
        <XCircle className="h-3 w-3" /> Objetada
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
      Pendiente
    </span>
  );
}

function newBlock(type: ImprovementBlockType): ImprovementBlock {
  return {
    id: `blk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    content: '',
    items: type === 'bullets' || type === 'numbered' ? [''] : [],
    imageDataUrl: '',
    caption: '',
  };
}

function safePdfFilename(raw: string): string {
  return (
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'plan_mejoramiento'
  );
}

async function generatePlanPdf(plan: ImprovementPlanRow): Promise<void> {
  if (plan.mode === 'PDF' && plan.pdfDataUrl) {
    triggerDataUrlDownload(plan.pdfDataUrl, plan.pdfFilename || `${safePdfFilename(plan.title)}.pdf`);
    return;
  }

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 14;
  const maxW = pageW - margin * 2;

  const logoData = await fetchUrlAsDataUrl(INSIGNIA_URL);

  // Header band
  doc.setFillColor(10, 94, 176);
  doc.rect(0, 0, pageW, 28, 'F');
  doc.setFillColor(245, 196, 0);
  doc.rect(0, 28, pageW, 1.5, 'F');

  if (logoData) {
    try {
      doc.addImage(logoData, 'JPEG', margin, 4, 20, 20);
    } catch {
      // ignore image error
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('INSTITUCIÓN EDUCATIVA TÉCNICA GABRIELA MISTRAL', logoData ? margin + 25 : margin, 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('Melgar, Tolima · Plan de Mejoramiento Académico (SIEE)', logoData ? margin + 25 : margin, 18);
  doc.text(`Generado el ${new Date().toLocaleDateString('es-CO')}`, logoData ? margin + 25 : margin, 23);

  let y = 37;
  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 18) {
      doc.addPage();
      y = 18;
    }
  };

  doc.setTextColor(26, 43, 109);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  const titleLines = doc.splitTextToSize(plan.title, maxW);
  doc.text(titleLines, margin, y);
  y += titleLines.length * 6 + 3;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 2.5 },
    headStyles: { fillColor: [237, 245, 252], textColor: [26, 43, 109] },
    body: [
      ['Curso / Grado', `${plan.courseCode} (Grado ${plan.gradeCode}°)` , 'Sede / Jornada', `${plan.campusName} · ${plan.shift}`],
      ['Asignatura / Área', `${plan.subjectName} (${plan.subjectArea})`, 'Periodo', plan.periodName || '—'],
      ['Docente', plan.teacherName, 'Fecha límite', plan.deadlineDueDate || 'Sin plazo'],
    ],
  });
  y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 20) + 7;

  // Teacher Guidelines box
  ensureSpace(24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(10, 94, 176);
  doc.text('Directrices del docente para evaluación posterior', margin, y);
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(35, 45, 60);
  const guideLines = doc.splitTextToSize(plan.teacherGuidelines || '—', maxW - 6);
  ensureSpace(guideLines.length * 4.5 + 8);
  doc.setFillColor(237, 245, 252);
  doc.roundedRect(margin, y - 3, maxW, guideLines.length * 4.5 + 6, 1.5, 1.5, 'F');
  doc.text(guideLines, margin + 3, y + 1.5);
  y += guideLines.length * 4.5 + 10;

  if (plan.evaluationCriteria) {
    ensureSpace(16);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(26, 43, 109);
    doc.text('Criterios de evaluación', margin, y);
    y += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(40, 50, 65);
    const critLines = doc.splitTextToSize(plan.evaluationCriteria, maxW);
    doc.text(critLines, margin, y);
    y += critLines.length * 4.5 + 7;
  }

  // Content blocks
  for (const blk of plan.contentBlocks || []) {
    if (blk.type === 'heading') {
      ensureSpace(12);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(26, 43, 109);
      const lines = doc.splitTextToSize(stripInlineMarkers(blk.content || ''), maxW);
      doc.text(lines, margin, y);
      y += lines.length * 5.2 + 2;
      doc.setDrawColor(198, 220, 242);
      doc.line(margin, y - 1, pageW - margin, y - 1);
      y += 4;
    } else if (blk.type === 'paragraph') {
      const lines = doc.splitTextToSize(stripInlineMarkers(blk.content || ''), maxW);
      ensureSpace(lines.length * 4.4 + 4);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.2);
      doc.setTextColor(35, 45, 60);
      doc.text(lines, margin, y);
      y += lines.length * 4.4 + 4;
    } else if (blk.type === 'bullets' || blk.type === 'numbered') {
      const items = (blk.items || []).filter((i) => i.trim());
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.2);
      doc.setTextColor(35, 45, 60);
      items.forEach((item, idx) => {
        const prefix = blk.type === 'bullets' ? '• ' : `${idx + 1}. `;
        const lines = doc.splitTextToSize(prefix + stripInlineMarkers(item), maxW - 5);
        ensureSpace(lines.length * 4.4 + 2);
        doc.text(lines, margin + 4, y);
        y += lines.length * 4.4 + 1.5;
      });
      y += 3;
    } else if (blk.type === 'image' && blk.imageDataUrl) {
      const fmt = blk.imageDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
      const imgProps = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 800, h: img.naturalHeight || 500 });
        img.onerror = () => resolve({ w: 800, h: 500 });
        img.src = blk.imageDataUrl!;
      });
      const drawW = Math.min(maxW - 10, 145);
      const drawH = Math.min(95, (imgProps.h / Math.max(1, imgProps.w)) * drawW);
      ensureSpace(drawH + 12);
      try {
        doc.addImage(blk.imageDataUrl, fmt, margin + (maxW - drawW) / 2, y, drawW, drawH);
        y += drawH + 3;
      } catch {
        // skip unreadable image
      }
      if (blk.caption) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(8);
        doc.setTextColor(90, 100, 115);
        const capLines = doc.splitTextToSize(blk.caption, maxW);
        doc.text(capLines, pageW / 2, y + 1, { align: 'center' });
        y += capLines.length * 3.8 + 4;
      }
    }
  }

  // Footer
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(120, 130, 145);
    doc.text(
      `I.E.T. Gabriela Mistral · Documento oficial de plan de mejoramiento · Página ${i} de ${totalPages}`,
      pageW / 2,
      pageH - 8,
      { align: 'center' }
    );
  }

  doc.save(`${safePdfFilename(plan.title)}.pdf`);
}

export function ImprovementPlansView({
  bootstrap,
  user,
  selectedPeriodId,
  onNotificationsChanged,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  selectedPeriodId: number;
  onNotificationsChanged?: () => void;
}) {
  const role = normalizeRole(user.role);
  const isAdmin = role === 'RECTOR' || role === 'COORDINADOR';
  const isTeacher = role === 'DOCENTE';
  const isStudent = role === 'ESTUDIANTE';
  const canAuthorPlans = role === 'RECTOR' || role === 'DOCENTE';

  const [tab, setTab] = useState<'deadlines' | 'plans' | 'grading'>(
    isAdmin ? 'deadlines' : isTeacher ? 'plans' : 'plans'
  );
  const [periodFilter, setPeriodFilter] = useState<number>(selectedPeriodId || bootstrap.periods[0]?.id || 0);
  useEffect(() => {
    if (selectedPeriodId) setPeriodFilter(selectedPeriodId);
  }, [selectedPeriodId]);

  const [deadlines, setDeadlines] = useState<ImprovementDeadlineRow[]>([]);
  const [plans, setPlans] = useState<ImprovementPlanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  // Admin: Deadline CRUD
  const [editingDeadlineId, setEditingDeadlineId] = useState<number | null>(null);
  const [dlTitle, setDlTitle] = useState('');
  const [dlCampusId, setDlCampusId] = useState<string>('');
  const [dlShift, setDlShift] = useState('Todas');
  const [dlOpenDate, setDlOpenDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dlDueDate, setDlDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().slice(0, 10);
  });
  const [dlGuidelines, setDlGuidelines] = useState('');
  const [deleteDlConfirm, setDeleteDlConfirm] = useState<number | null>(null);

  // Plan preview modal
  const [previewPlan, setPreviewPlan] = useState<ImprovementPlanRow | null>(null);
  const [exportingPdfId, setExportingPdfId] = useState<number | null>(null);

  // Teacher/Rector: Plan editor modal
  const availableAssignments = useMemo(() => {
    const active = bootstrap.teacherAssignments.filter((a) => a.active);
    const scoped = isTeacher ? active.filter((a) => a.teacherUserId === user.id) : active;
    return scoped.map((a) => {
      const course = bootstrap.courses.find((c) => c.id === a.courseId);
      const subject = bootstrap.subjects.find((s) => s.id === a.subjectId);
      const teacher = bootstrap.users.find((u) => u.id === a.teacherUserId);
      const campus = course ? bootstrap.campuses.find((c) => c.id === course.campusId) : null;
      return {
        id: a.id,
        label: `${course?.code ?? '—'} · ${subject?.name ?? 'Materia'} (${campus?.name ?? 'Sede'} · ${course?.shift ?? ''})${isTeacher ? '' : ` — ${teacher?.fullName ?? 'Docente'}`}`,
        courseId: a.courseId,
        courseCode: course?.code ?? '—',
        subjectName: subject?.name ?? 'Materia',
      };
    });
  }, [bootstrap, isTeacher, user.id]);

  const [showPlanModal, setShowPlanModal] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState<number | null>(null);
  const [planAssignmentId, setPlanAssignmentId] = useState<number>(availableAssignments[0]?.id ?? 0);
  const [planDeadlineId, setPlanDeadlineId] = useState<string>('');
  const [planTitle, setPlanTitle] = useState('');
  const [planMode, setPlanMode] = useState<'PDF' | 'EDITOR'>('EDITOR');
  const [planPdfDataUrl, setPlanPdfDataUrl] = useState('');
  const [planPdfFilename, setPlanPdfFilename] = useState('');
  const [planBlocks, setPlanBlocks] = useState<ImprovementBlock[]>([
    { ...newBlock('heading'), content: 'Objetivo del plan de mejoramiento' },
    { ...newBlock('paragraph'), content: '' },
  ]);
  const [planGuidelines, setPlanGuidelines] = useState('');
  const [planCriteria, setPlanCriteria] = useState('');
  const [savingPlan, setSavingPlan] = useState(false);
  const [deletePlanConfirm, setDeletePlanConfirm] = useState<number | null>(null);
  const blockInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  // Teacher/Rector: Eligible students (< 3.0) & grading modal
  const [selectedPlanForGrading, setSelectedPlanForGrading] = useState<number>(0);
  const [eligibleStudents, setEligibleStudents] = useState<EligibleStudentImprovementRow[]>([]);
  const [loadingEligible, setLoadingEligible] = useState(false);
  const [gradingStudent, setGradingStudent] = useState<EligibleStudentImprovementRow | null>(null);
  const [grScore, setGrScore] = useState('');
  const [grObs, setGrObs] = useState('');
  const [grMoments, setGrMoments] = useState<RecoveryMoment[]>([]);
  const [grEvalDesc, setGrEvalDesc] = useState('');
  const [grEvalFileName, setGrEvalFileName] = useState('');
  const [grEvalFileUrl, setGrEvalFileUrl] = useState('');
  const [savingRecord, setSavingRecord] = useState(false);

  // Student: Confirmation / Objection modal
  const [confirmModal, setConfirmModal] = useState<{
    plan: ImprovementPlanRow;
    status: 'CONFIRMADA' | 'OBJETADA';
  } | null>(null);
  const [studentComment, setStudentComment] = useState('');
  const [submittingConfirm, setSubmittingConfirm] = useState(false);

  // Filters for admin supervision
  const [supSearch, setSupSearch] = useState('');
  const [supMode, setSupMode] = useState<'' | 'PDF' | 'EDITOR'>('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const qs = periodFilter ? `?periodId=${periodFilter}` : '';
      const [dlRes, plRes] = await Promise.all([
        authFetch(`/api/improvement/deadlines${qs}`),
        authFetch(`/api/improvement/plans${qs}`),
      ]);
      if (dlRes.ok) {
        setDeadlines(await dlRes.json());
      }
      if (plRes.ok) {
        const list: ImprovementPlanRow[] = await plRes.json();
        setPlans(list);
        setSelectedPlanForGrading((prev) =>
          prev && list.some((p) => p.id === prev) ? prev : (list[0]?.id ?? 0)
        );
      } else {
        const j = await plRes.json().catch(() => ({}));
        setErr(j.error || 'No se pudieron cargar los planes de mejoramiento.');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error cargando planes de mejoramiento.');
    } finally {
      setLoading(false);
    }
  }, [periodFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeGradingPlan = useMemo(
    () => plans.find((p) => p.id === selectedPlanForGrading) ?? null,
    [plans, selectedPlanForGrading]
  );

  const loadEligibleForPlan = useCallback(async (plan: ImprovementPlanRow | null) => {
    if (!plan || isStudent) {
      setEligibleStudents([]);
      return;
    }
    setLoadingEligible(true);
    try {
      const res = await authFetch(
        `/api/improvement/eligible-students/${plan.assignmentId}/${plan.periodId}`
      );
      if (res.ok) {
        const data = await res.json();
        setEligibleStudents(data.students || []);
      } else {
        setEligibleStudents([]);
      }
    } catch {
      setEligibleStudents([]);
    } finally {
      setLoadingEligible(false);
    }
  }, [isStudent]);

  useEffect(() => {
    if (tab === 'grading' && activeGradingPlan) {
      void loadEligibleForPlan(activeGradingPlan);
    }
  }, [tab, activeGradingPlan, loadEligibleForPlan]);

  // Coordinator allowed campuses for deadlines
  const allowedCampuses = useMemo(() => {
    if (role !== 'COORDINADOR') return bootstrap.campuses;
    const scopeIds = new Set((user.coordinatorScopes || []).map((s) => s.campusId));
    if (scopeIds.size === 0 && user.campusId) scopeIds.add(user.campusId);
    return bootstrap.campuses.filter((c) => scopeIds.has(c.id));
  }, [bootstrap.campuses, role, user.campusId, user.coordinatorScopes]);

  // -------- Deadline CRUD --------
  const resetDeadlineForm = () => {
    setEditingDeadlineId(null);
    setDlTitle('');
    setDlCampusId(allowedCampuses.length === 1 ? String(allowedCampuses[0].id) : '');
    setDlShift('Todas');
    setDlOpenDate(new Date().toISOString().slice(0, 10));
    const d = new Date();
    d.setDate(d.getDate() + 14);
    setDlDueDate(d.toISOString().slice(0, 10));
    setDlGuidelines('');
  };

  const handleSaveDeadline = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const payload = {
        periodId: periodFilter || bootstrap.periods[0]?.id,
        campusId: dlCampusId ? Number(dlCampusId) : null,
        shift: dlShift || 'Todas',
        title: dlTitle.trim(),
        openDate: dlOpenDate,
        dueDate: dlDueDate,
        guidelines: dlGuidelines.trim(),
      };
      const url = editingDeadlineId
        ? `/api/improvement/deadlines/${editingDeadlineId}`
        : '/api/improvement/deadlines';
      const res = await authFetch(url, {
        method: editingDeadlineId ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo guardar el plazo.');
      setMsg(editingDeadlineId ? 'Plazo actualizado correctamente.' : 'Plazo de mejoramiento creado.');
      resetDeadlineForm();
      void loadAll();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Error guardando plazo.');
    }
  };

  const handleEditDeadline = (d: ImprovementDeadlineRow) => {
    setEditingDeadlineId(d.id);
    setDlTitle(d.title);
    setDlCampusId(d.campusId ? String(d.campusId) : '');
    setDlShift(d.shift || 'Todas');
    setDlOpenDate(d.openDate);
    setDlDueDate(d.dueDate);
    setDlGuidelines(d.guidelines || '');
  };

  const handleDeleteDeadline = async (id: number) => {
    setErr('');
    const res = await authFetch(`/api/improvement/deadlines/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setDeleteDlConfirm(null);
      setMsg('Plazo eliminado.');
      void loadAll();
    } else {
      const j = await res.json().catch(() => ({}));
      setErr(j.error || 'No se pudo eliminar el plazo.');
    }
  };

  // -------- Plan Authoring --------
  const openCreatePlanModal = () => {
    setEditingPlanId(null);
    setPlanAssignmentId(availableAssignments[0]?.id ?? 0);
    setPlanDeadlineId(deadlines[0] ? String(deadlines[0].id) : '');
    setPlanTitle('');
    setPlanMode('EDITOR');
    setPlanPdfDataUrl('');
    setPlanPdfFilename('');
    setPlanBlocks([
      { ...newBlock('heading'), content: 'Temáticas y DBA a reforzar' },
      { ...newBlock('paragraph'), content: '' },
      { ...newBlock('heading'), content: 'Actividades a desarrollar' },
      { ...newBlock('bullets'), items: [''] },
    ]);
    setPlanGuidelines('');
    setPlanCriteria('');
    setShowPlanModal(true);
  };

  const openEditPlanModal = (p: ImprovementPlanRow) => {
    setEditingPlanId(p.id);
    setPlanAssignmentId(p.assignmentId);
    setPlanDeadlineId(p.deadlineId ? String(p.deadlineId) : '');
    setPlanTitle(p.title);
    setPlanMode(p.mode);
    setPlanPdfDataUrl(p.pdfDataUrl || '');
    setPlanPdfFilename(p.pdfFilename || '');
    setPlanBlocks(
      p.contentBlocks && p.contentBlocks.length > 0
        ? p.contentBlocks.map((b) => ({ ...b, items: b.items ? [...b.items] : [] }))
        : [newBlock('paragraph')]
    );
    setPlanGuidelines(p.teacherGuidelines || '');
    setPlanCriteria(p.evaluationCriteria || '');
    setShowPlanModal(true);
  };

  const handlePlanPdfUpload = async (file: File | null) => {
    if (!file) return;
    setErr('');
    try {
      const res = await readPdfFileToDataUrl(file);
      setPlanPdfDataUrl(res.dataUrl);
      setPlanPdfFilename(res.filename);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'PDF inválido.');
    }
  };

  const handleBlockImageUpload = async (blockId: string, file: File | null) => {
    if (!file) return;
    setErr('');
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 1200, 0.82);
      setPlanBlocks((prev) => prev.map((b) => (b.id === blockId ? { ...b, imageDataUrl: dataUrl } : b)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No se pudo cargar la imagen.');
    }
  };

  const wrapSelection = (blockId: string, marker: '**' | '*') => {
    const el = blockInputRefs.current[blockId];
    setPlanBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== blockId) return b;
        const text = b.content || '';
        if (!el) return { ...b, content: `${text}${marker}texto${marker}` };
        const start = el.selectionStart ?? text.length;
        const end = el.selectionEnd ?? text.length;
        const selected = text.slice(start, end) || 'texto';
        return { ...b, content: `${text.slice(0, start)}${marker}${selected}${marker}${text.slice(end)}` };
      })
    );
  };

  const moveBlock = (idx: number, dir: -1 | 1) => {
    setPlanBlocks((prev) => {
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!planAssignmentId) {
      setErr('Selecciona el curso y asignatura asignada.');
      return;
    }
    if (planMode === 'PDF' && !planPdfDataUrl) {
      setErr('Carga el archivo PDF del plan de mejoramiento o cambia al editor estructurado.');
      return;
    }
    if (planGuidelines.trim().length < 5) {
      setErr('Escribe las directrices para evaluar posteriormente a los estudiantes (mín. 5 caracteres).');
      return;
    }
    setSavingPlan(true);
    try {
      const payload = {
        assignmentId: Number(planAssignmentId),
        periodId: periodFilter || bootstrap.periods[0]?.id,
        deadlineId: planDeadlineId ? Number(planDeadlineId) : null,
        title: planTitle.trim(),
        mode: planMode,
        pdfDataUrl: planMode === 'PDF' ? planPdfDataUrl : '',
        pdfFilename: planMode === 'PDF' ? planPdfFilename : '',
        contentBlocks: planMode === 'EDITOR' ? planBlocks : [],
        teacherGuidelines: planGuidelines.trim(),
        evaluationCriteria: planCriteria.trim(),
      };
      const url = editingPlanId
        ? `/api/improvement/plans/${editingPlanId}`
        : '/api/improvement/plans';
      const res = await authFetch(url, {
        method: editingPlanId ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo guardar el plan.');
      setShowPlanModal(false);
      setMsg(editingPlanId ? 'Plan de mejoramiento actualizado.' : 'Plan de mejoramiento publicado para estudiantes < 3.0.');
      void loadAll();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Error guardando plan.');
    } finally {
      setSavingPlan(false);
    }
  };

  const handleDeletePlan = async (id: number) => {
    const res = await authFetch(`/api/improvement/plans/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setDeletePlanConfirm(null);
      setMsg('Plan de mejoramiento eliminado.');
      void loadAll();
    } else {
      const j = await res.json().catch(() => ({}));
      setErr(j.error || 'No se pudo eliminar el plan.');
    }
  };

  // -------- Grading (< 3.0 students) --------
  const openGradingModal = (st: EligibleStudentImprovementRow) => {
    setGradingStudent(st);
    setGrScore(st.record?.finalScore !== null && st.record?.finalScore !== undefined ? String(st.record.finalScore) : '');
    setGrObs(st.record?.observations ?? '');
    setGrMoments(
      st.record?.moments && st.record.moments.length > 0
        ? st.record.moments.map((m) => ({ ...m }))
        : [{ label: 'Entrega del plan', date: new Date().toISOString().slice(0, 10), note: '' }]
    );
    setGrEvalDesc(st.record?.evaluationDescription ?? '');
    setGrEvalFileName(st.record?.evaluationFileName ?? '');
    setGrEvalFileUrl(st.record?.evaluationFileDataUrl ?? '');
  };

  const handleEvalAttachmentUpload = async (file: File | null) => {
    if (!file) return;
    setErr('');
    try {
      const res = await readAttachmentFileToDataUrl(file);
      setGrEvalFileUrl(res.dataUrl);
      setGrEvalFileName(res.filename);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Archivo de evaluación no válido.');
    }
  };

  const handleSaveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGradingPlan || !gradingStudent) return;
    setErr('');
    setMsg('');
    const numScore = grScore.trim() === '' ? null : Number(grScore);
    if (numScore !== null && (Number.isNaN(numScore) || numScore < 1.0 || numScore > 5.0)) {
      setErr('La nota final de recuperación debe estar entre 1.0 y 5.0.');
      return;
    }
    const cleanMoments = grMoments
      .map((m) => ({ label: m.label.trim(), date: m.date.trim(), note: (m.note || '').trim() }))
      .filter((m) => m.label && m.date);

    setSavingRecord(true);
    try {
      const res = await authFetch(
        `/api/improvement/plans/${activeGradingPlan.id}/records/${gradingStudent.studentId}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            finalScore: numScore,
            observations: grObs.trim(),
            moments: cleanMoments,
            evaluationDescription: grEvalDesc.trim(),
            evaluationFileName: grEvalFileName,
            evaluationFileDataUrl: grEvalFileUrl,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo guardar el registro.');
      setGradingStudent(null);
      setMsg(
        numScore !== null
          ? 'Nota final y seguimiento guardados. Se notificó automáticamente al coordinador.'
          : 'Seguimiento del estudiante actualizado.'
      );
      void loadAll();
      void loadEligibleForPlan(activeGradingPlan);
      onNotificationsChanged?.();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Error guardando calificación.');
    } finally {
      setSavingRecord(false);
    }
  };

  // -------- Student confirmation / objection --------
  const handleSubmitStudentConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmModal || !confirmModal.plan.myRecord) return;
    if (confirmModal.status === 'OBJETADA' && studentComment.trim().length < 5) {
      setErr('Indica el motivo por el cual no estás conforme con la nota (mínimo 5 caracteres).');
      return;
    }
    setSubmittingConfirm(true);
    setErr('');
    setMsg('');
    try {
      const res = await authFetch(
        `/api/improvement/records/${confirmModal.plan.myRecord.id}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({
            status: confirmModal.status,
            comment: studentComment.trim(),
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo registrar tu respuesta.');
      setMsg(
        confirmModal.status === 'CONFIRMADA'
          ? 'Nota confirmada. Se notificó al coordinador y al docente del área.'
          : 'Inconformidad registrada. Se notificó al coordinador y al docente para revisión.'
      );
      setConfirmModal(null);
      setStudentComment('');
      void loadAll();
      onNotificationsChanged?.();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Error enviando respuesta.');
    } finally {
      setSubmittingConfirm(false);
    }
  };

  const handleDownloadPdf = async (p: ImprovementPlanRow) => {
    setExportingPdfId(p.id);
    setErr('');
    try {
      await generatePlanPdf(p);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'No fue posible generar el PDF.');
    } finally {
      setExportingPdfId(null);
    }
  };

  const filteredPlans = useMemo(() => {
    const q = supSearch.trim().toLowerCase();
    return plans.filter((p) => {
      if (supMode && p.mode !== supMode) return false;
      if (!q) return true;
      return `${p.title} ${p.courseCode} ${p.subjectName} ${p.teacherName} ${p.campusName}`.toLowerCase().includes(q);
    });
  }, [plans, supSearch, supMode]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500">
            {isStudent
              ? 'Planes asignados únicamente para asignaturas con rendimiento inferior a 3.0 en el periodo'
              : isAdmin
                ? 'Define plazos y directrices institucionales y supervisa los planes cargados por los docentes'
                : 'Carga planes en PDF o editor estructurado, registra momentos y califica recuperación (< 3.0)'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
            Planes de mejoramiento
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={periodFilter}
            onChange={(e) => setPeriodFilter(Number(e.target.value))}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-800"
          >
            {bootstrap.periods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.academicYear}
              </option>
            ))}
          </select>
          {canAuthorPlans && (
            <button
              onClick={openCreatePlanModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
            >
              <Plus className="h-3.5 w-3.5" /> Nuevo plan
            </button>
          )}
        </div>
      </div>

      {/* Role Navigation Tabs */}
      {!isStudent && (
        <div className="flex flex-wrap gap-2">
          {isAdmin && (
            <button
              onClick={() => setTab('deadlines')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium ${
                tab === 'deadlines' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'
              }`}
            >
              <CalendarClock className="h-3.5 w-3.5" /> Plazos y directrices ({deadlines.length})
            </button>
          )}
          <button
            onClick={() => setTab('plans')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium ${
              tab === 'plans' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'
            }`}
          >
            <BookMarked className="h-3.5 w-3.5" />
            {isAdmin ? `Supervisión de planes (${plans.length})` : `Mis planes cargados (${plans.length})`}
          </button>
          {canAuthorPlans && (
            <button
              onClick={() => setTab('grading')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium ${
                tab === 'grading' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700'
              }`}
            >
              <ClipboardCheck className="h-3.5 w-3.5" /> Estudiantes (&lt; 3.0) y notas
            </button>
          )}
        </div>
      )}

      {err && (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          <span>{err}</span>
          <button onClick={() => setErr('')}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {msg && (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <span>{msg}</span>
          <button onClick={() => setMsg('')}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {loading ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Cargando información de planes de mejoramiento...
        </div>
      ) : isStudent ? (
        /* ==================== STUDENT VIEW ==================== */
        <div className="space-y-4">
          {plans.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-8 text-center">
              <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-600" />
              <p className="mt-2 font-display text-base font-semibold text-emerald-950">
                No tienes planes de mejoramiento pendientes en este periodo
              </p>
              <p className="mt-1 text-xs text-emerald-800">
                Solo los estudiantes con calificación definitiva inferior a 3.0 al final del periodo deben realizar plan de mejoramiento.
              </p>
            </div>
          ) : (
            plans.map((p) => {
              const rec = p.myRecord;
              const hasFinalScore = rec && rec.finalScore !== null && rec.finalScore !== undefined;
              return (
                <article key={p.id} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-start">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-[#EDF5FC] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#0A5EB0]">
                          {p.courseCode} · {p.subjectName}
                        </span>
                        <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                          {p.mode === 'PDF' ? 'Documento PDF' : 'Plan estructurado'}
                        </span>
                        {p.deadlineDueDate && (
                          <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                            <CalendarClock className="h-3 w-3" /> Plazo: {p.deadlineDueDate}
                          </span>
                        )}
                      </div>
                      <h2 className="font-display text-lg font-semibold text-slate-900">{p.title}</h2>
                      <p className="text-xs text-slate-500">
                        Docente: {p.teacherName} · {p.periodName} · Nota del periodo:{' '}
                        <span className="font-mono font-bold text-red-700">
                          {(rec?.originalPeriodGrade ?? p.myPeriodGrade ?? 0).toFixed(2)}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => setPreviewPlan(p)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" /> Ver plan
                      </button>
                      <button
                        disabled={exportingPdfId === p.id}
                        onClick={() => void handleDownloadPdf(p)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-3 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-60"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {exportingPdfId === p.id ? 'Generando...' : 'Descargar PDF'}
                      </button>
                    </div>
                  </div>

                  {/* Teacher Guidelines */}
                  <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC]/60 p-3.5 text-xs">
                    <div className="font-semibold text-[#1A2B6D]">Directrices del docente para tu evaluación</div>
                    <p className="mt-1 whitespace-pre-line text-slate-700">{p.teacherGuidelines}</p>
                    {p.evaluationCriteria && (
                      <p className="mt-2 text-[11px] text-slate-600">
                        <strong>Criterios de evaluación:</strong> {p.evaluationCriteria}
                      </p>
                    )}
                  </div>

                  {/* Recovery Grade & Student Confirmation */}
                  {rec ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-4">
                          <div>
                            <div className="text-[11px] text-slate-500">Nota final recuperación</div>
                            <div
                              className={`font-mono text-2xl font-bold ${
                                !hasFinalScore
                                  ? 'text-slate-400'
                                  : rec.finalScore! >= 3.0
                                    ? 'text-emerald-700'
                                    : 'text-red-700'
                              }`}
                            >
                              {hasFinalScore ? rec.finalScore!.toFixed(2) : 'Pendiente'}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500 mb-0.5">Estado de confirmación</div>
                            {confirmationBadge(rec.studentConfirmation)}
                          </div>
                        </div>
                        {hasFinalScore && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              onClick={() => {
                                setStudentComment('');
                                setConfirmModal({ plan: p, status: 'CONFIRMADA' });
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-700"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" /> Confirmar nota
                            </button>
                            <button
                              onClick={() => {
                                setStudentComment(rec.studentConfirmation === 'OBJETADA' ? rec.studentComment : '');
                                setConfirmModal({ plan: p, status: 'OBJETADA' });
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
                            >
                              <XCircle className="h-3.5 w-3.5" /> No estoy conforme
                            </button>
                          </div>
                        )}
                      </div>

                      {rec.observations && (
                        <div className="text-xs text-slate-700">
                          <strong>Observaciones del docente:</strong> {rec.observations}
                        </div>
                      )}

                      {rec.moments && rec.moments.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-semibold text-slate-600">Momentos de presentación</div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {rec.moments.map((m, i) => (
                              <div key={i} className="rounded border border-slate-200 bg-white px-3 py-2 text-[11px]">
                                <div className="flex justify-between font-medium text-slate-800">
                                  <span>{m.label}</span>
                                  <span className="font-mono text-slate-500">{m.date}</span>
                                </div>
                                {m.note && <div className="mt-0.5 text-slate-600">{m.note}</div>}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {(rec.evaluationDescription || rec.evaluationFileDataUrl) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-xs">
                          <div className="text-slate-700">
                            <strong>Evaluación aplicada:</strong> {rec.evaluationDescription || 'Adjunto disponible'}
                          </div>
                          {rec.evaluationFileDataUrl && (
                            <button
                              onClick={() =>
                                triggerDataUrlDownload(rec.evaluationFileDataUrl, rec.evaluationFileName || 'evaluacion.pdf')
                              }
                              className="inline-flex items-center gap-1 font-medium text-[#0A5EB0] hover:underline"
                            >
                              <Paperclip className="h-3.5 w-3.5" /> Descargar ({rec.evaluationFileName || 'archivo'})
                            </button>
                          )}
                        </div>
                      )}

                      {rec.studentComment && (
                        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          <strong>Tu comentario enviado:</strong> {rec.studentComment}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                      Aún no se ha registrado calificación final de recuperación. Revisa las directrices y descarga el plan para prepararte.
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      ) : tab === 'deadlines' && isAdmin ? (
        /* ==================== ADMIN: DEADLINES & GUIDELINES ==================== */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleSaveDeadline} className="space-y-3.5 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {editingDeadlineId ? 'Editar plazo de mejoramiento' : 'Establecer nuevo plazo'}
              </h2>
              <p className="text-xs text-slate-500">
                Define fechas límite y directrices institucionales para los docentes en este periodo.
              </p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Título del plazo</label>
              <input
                required
                value={dlTitle}
                onChange={(e) => setDlTitle(e.target.value)}
                placeholder="Ej. Recuperación Periodo 1 — 2026"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Sede</label>
                <select
                  value={dlCampusId}
                  onChange={(e) => setDlCampusId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  {role === 'RECTOR' && <option value="">Todas las sedes</option>}
                  {allowedCampuses.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Jornada</label>
                <select
                  value={dlShift}
                  onChange={(e) => setDlShift(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="Todas">Todas</option>
                  <option value="Mañana">Mañana</option>
                  <option value="Tarde">Tarde</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Fecha inicio</label>
                <input
                  required
                  type="date"
                  value={dlOpenDate}
                  onChange={(e) => setDlOpenDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Fecha cierre</label>
                <input
                  required
                  type="date"
                  value={dlDueDate}
                  onChange={(e) => setDlDueDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Directrices institucionales</label>
              <textarea
                rows={4}
                value={dlGuidelines}
                onChange={(e) => setDlGuidelines(e.target.value)}
                placeholder="Indicaciones sobre entrega de planes, sustentación, rúbrica y seguimiento..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                className="flex-1 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
              >
                {editingDeadlineId ? 'Guardar cambios' : 'Publicar plazo'}
              </button>
              {editingDeadlineId && (
                <button
                  type="button"
                  onClick={resetDeadlineForm}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700"
                >
                  Cancelar
                </button>
              )}
            </div>
          </form>

          <div className="space-y-3 lg:col-span-7">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Plazos establecidos ({deadlines.length})
            </h2>
            {deadlines.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No hay plazos definidos para este periodo.
              </div>
            ) : (
              deadlines.map((d) => (
                <article key={d.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">{d.title}</h3>
                        <span
                          className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                            d.isExpired
                              ? 'border-red-200 bg-red-50 text-red-700'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {d.isExpired ? 'Cerrado' : 'Vigente'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {d.campusName || 'Todas las sedes'} · Jornada {d.shift} · {d.periodName} · Creado por {d.createdByName}
                      </p>
                    </div>
                    <div className="font-mono text-xs font-semibold text-[#0A5EB0]">
                      {d.openDate} → {d.dueDate}
                    </div>
                  </div>
                  {d.guidelines && (
                    <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 whitespace-pre-line">
                      {d.guidelines}
                    </p>
                  )}
                  <div className="flex justify-end gap-3 text-xs">
                    <button
                      onClick={() => handleEditDeadline(d)}
                      className="inline-flex items-center gap-1 font-medium text-[#0A5EB0] hover:underline"
                    >
                      <Edit3 className="h-3.5 w-3.5" /> Editar
                    </button>
                    {deleteDlConfirm === d.id ? (
                      <span className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => handleDeleteDeadline(d.id)}
                          className="rounded bg-red-600 px-2 py-0.5 text-white font-medium"
                        >
                          Confirmar
                        </button>
                        <button onClick={() => setDeleteDlConfirm(null)} className="text-slate-600">
                          Cancelar
                        </button>
                      </span>
                    ) : (
                      <button
                        onClick={() => setDeleteDlConfirm(d.id)}
                        className="inline-flex items-center gap-1 font-medium text-red-700 hover:underline"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Eliminar
                      </button>
                    )}
                  </div>
                </article>
              ))
            )}
          </div>
        </div>
      ) : tab === 'plans' ? (
        /* ==================== ADMIN SUPERVISION / TEACHER PLANS LIST ==================== */
        <div className="space-y-4">
          {/* Active Deadlines banner for teachers */}
          {!isAdmin && deadlines.length > 0 && (
            <div className="rounded-xl border border-[#C6DCF2] bg-[#EDF5FC]/70 p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#1A2B6D]">
                <CalendarClock className="h-4 w-4 text-[#0A5EB0]" />
                Plazos vigentes establecidos por Coordinación / Rectoría
              </div>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {deadlines.slice(0, 4).map((d) => (
                  <div key={d.id} className="rounded-lg border border-[#C6DCF2] bg-white px-3 py-2 text-xs">
                    <div className="flex justify-between gap-2 font-medium text-slate-900">
                      <span>{d.title}</span>
                      <span className="font-mono text-[#0A5EB0]">{d.dueDate}</span>
                    </div>
                    {d.guidelines && <p className="mt-1 text-[11px] text-slate-600 line-clamp-2">{d.guidelines}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={supSearch}
                onChange={(e) => setSupSearch(e.target.value)}
                placeholder="Buscar curso, materia, docente o título..."
                className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              />
              <select
                value={supMode}
                onChange={(e) => setSupMode(e.target.value as '' | 'PDF' | 'EDITOR')}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                <option value="">Todos los formatos</option>
                <option value="PDF">Solo PDF subido</option>
                <option value="EDITOR">Solo editor estructurado</option>
              </select>
            </div>
          </div>

          {filteredPlans.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              {canAuthorPlans
                ? 'Aún no hay planes de mejoramiento cargados para este periodo. Usa el botón "Nuevo plan" para publicar uno.'
                : 'No hay planes cargados por docentes en tu sede y jornada para este periodo.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {filteredPlans.map((p) => (
                <article key={p.id} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-[#EDF5FC] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#0A5EB0]">
                            {p.courseCode} · {p.subjectName}
                          </span>
                          <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                            {p.mode === 'PDF' ? 'PDF adjunto' : 'Editor'}
                          </span>
                          {p.deadlineDueDate && (
                            <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                              Plazo: {p.deadlineDueDate}
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1.5 font-display text-base font-semibold text-slate-900">{p.title}</h3>
                        <p className="text-[11px] text-slate-500">
                          {p.teacherName} · {p.campusName} ({p.shift}) · {p.periodName}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                      <div className="font-semibold text-slate-700">Directrices dejadas por el docente:</div>
                      <p className="mt-0.5 whitespace-pre-line text-slate-600 line-clamp-3">{p.teacherGuidelines}</p>
                    </div>

                    {/* Progress KPIs */}
                    <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                      <div className="rounded border border-slate-200 bg-white p-2">
                        <div className="font-mono text-base font-bold text-slate-900">{p.eligibleCount}</div>
                        <div className="text-slate-500">&lt; 3.0</div>
                      </div>
                      <div className="rounded border border-slate-200 bg-white p-2">
                        <div className="font-mono text-base font-bold text-[#0A5EB0]">{p.gradedCount}</div>
                        <div className="text-slate-500">Calificados</div>
                      </div>
                      <div className="rounded border border-emerald-200 bg-emerald-50/50 p-2">
                        <div className="font-mono text-base font-bold text-emerald-700">{p.confirmedCount}</div>
                        <div className="text-emerald-700">Confirm.</div>
                      </div>
                      <div className="rounded border border-red-200 bg-red-50/50 p-2">
                        <div className="font-mono text-base font-bold text-red-700">{p.objectedCount}</div>
                        <div className="text-red-700">Objetados</div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => setPreviewPlan(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" /> Ver
                      </button>
                      <button
                        disabled={exportingPdfId === p.id}
                        onClick={() => void handleDownloadPdf(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-2.5 py-1.5 font-medium text-[#0A5EB0] hover:bg-[#dcebfa]"
                      >
                        <Download className="h-3.5 w-3.5" /> PDF
                      </button>
                      {canAuthorPlans && (
                        <button
                          onClick={() => {
                            setSelectedPlanForGrading(p.id);
                            setTab('grading');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#1A2B6D] px-2.5 py-1.5 font-medium text-white hover:opacity-95"
                        >
                          <ClipboardCheck className="h-3.5 w-3.5" /> Calificar
                        </button>
                      )}
                    </div>
                    {canAuthorPlans && (
                      <div className="flex items-center gap-2.5">
                        <button
                          onClick={() => openEditPlanModal(p)}
                          className="font-medium text-[#0A5EB0] hover:underline"
                        >
                          Editar
                        </button>
                        {deletePlanConfirm === p.id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              onClick={() => handleDeletePlan(p.id)}
                              className="rounded bg-red-600 px-2 py-0.5 text-white font-medium"
                            >
                              Sí
                            </button>
                            <button onClick={() => setDeletePlanConfirm(null)} className="text-slate-500">
                              No
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => setDeletePlanConfirm(p.id)}
                            className="font-medium text-red-700 hover:underline"
                          >
                            Eliminar
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* ==================== GRADING TAB (ELIGIBLE STUDENTS < 3.0) ==================== */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex-1 min-w-[240px]">
              <label className="mb-1 block text-[11px] font-medium text-slate-600">
                Selecciona el plan de mejoramiento para registrar notas, momentos y evaluación
              </label>
              <select
                value={selectedPlanForGrading}
                onChange={(e) => setSelectedPlanForGrading(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium"
              >
                {plans.length === 0 && <option value={0}>No hay planes publicados</option>}
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.courseCode} · {p.subjectName} — {p.title} ({p.eligibleCount} est. &lt; 3.0)
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
              Solo se listan estudiantes con nota definitiva inferior a <strong>3.0</strong> en el periodo.
            </div>
          </div>

          {!activeGradingPlan ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              Crea primero un plan de mejoramiento para calificar a los estudiantes con rendimiento bajo.
            </div>
          ) : loadingEligible ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              Calculando estudiantes con nota inferior a 3.0...
            </div>
          ) : eligibleStudents.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-8 text-center text-xs text-emerald-800">
              <CheckCircle2 className="mx-auto mb-2 h-7 w-7 text-emerald-600" />
              Ningún estudiante de este curso presenta calificación definitiva inferior a 3.0 en este periodo.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Estudiante</th>
                    <th className="px-3 py-3 text-center">Nota periodo</th>
                    <th className="px-3 py-3 text-center">Momentos</th>
                    <th className="px-3 py-3 text-center">Nota final recup.</th>
                    <th className="px-3 py-3 text-center">Confirmación est.</th>
                    <th className="px-3 py-3">Observaciones / Evaluación</th>
                    <th className="px-4 py-3 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {eligibleStudents.map((st) => (
                    <tr key={st.studentId} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{st.fullName}</div>
                        <div className="font-mono text-[10px] text-slate-500">{st.documentNumber}</div>
                      </td>
                      <td className="px-3 py-3 text-center font-mono font-bold text-red-700">
                        {st.finalGrade.toFixed(2)}
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-slate-600">
                        {st.record?.moments?.length ?? 0}
                      </td>
                      <td className="px-3 py-3 text-center font-mono font-bold">
                        {st.record?.finalScore !== null && st.record?.finalScore !== undefined ? (
                          <span className={st.record.finalScore >= 3.0 ? 'text-emerald-700' : 'text-red-700'}>
                            {st.record.finalScore.toFixed(2)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-center">
                        {st.record ? confirmationBadge(st.record.studentConfirmation) : <span className="text-slate-400">—</span>}
                        {st.record?.studentComment && (
                          <div className="mt-1 max-w-[180px] mx-auto text-[10px] text-red-700 truncate" title={st.record.studentComment}>
                            “{st.record.studentComment}”
                          </div>
                        )}
                      </td>
                      <td className="max-w-xs px-3 py-3 text-[11px] text-slate-600">
                        <div className="truncate">{st.record?.observations || 'Sin observaciones'}</div>
                        {st.record?.evaluationFileDataUrl && (
                          <button
                            onClick={() =>
                              triggerDataUrlDownload(
                                st.record!.evaluationFileDataUrl,
                                st.record!.evaluationFileName || 'evaluacion.pdf'
                              )
                            }
                            className="mt-0.5 inline-flex items-center gap-1 text-[#0A5EB0] hover:underline"
                          >
                            <Paperclip className="h-3 w-3" /> {st.record.evaluationFileName || 'Adjunto'}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => openGradingModal(st)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0A5EB0] px-3 py-1.5 font-medium text-white hover:bg-[#084C8F]"
                        >
                          <Edit3 className="h-3 w-3" /> Registrar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== PLAN PREVIEW MODAL ==================== */}
      {previewPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-6 flex w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl max-h-[90vh]">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-[11px] font-medium text-[#0A5EB0]">
                  {previewPlan.courseCode} · {previewPlan.subjectName} · {previewPlan.teacherName}
                </p>
                <h3 className="font-display text-lg font-semibold text-slate-900">{previewPlan.title}</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  disabled={exportingPdfId === previewPlan.id}
                  onClick={() => void handleDownloadPdf(previewPlan)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#084C8F]"
                >
                  <Download className="h-3.5 w-3.5" /> Descargar PDF
                </button>
                <button onClick={() => setPreviewPlan(null)} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto p-6 space-y-5">
              <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC]/70 p-4 text-xs">
                <div className="font-semibold text-[#1A2B6D]">Directrices para evaluación posterior</div>
                <p className="mt-1 whitespace-pre-line text-slate-700">{previewPlan.teacherGuidelines}</p>
                {previewPlan.evaluationCriteria && (
                  <p className="mt-2 text-slate-600">
                    <strong>Criterios de evaluación:</strong> {previewPlan.evaluationCriteria}
                  </p>
                )}
              </div>

              {previewPlan.mode === 'PDF' && previewPlan.pdfDataUrl ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <FileText className="h-4 w-4 text-[#0A5EB0]" />
                      {previewPlan.pdfFilename || 'plan_mejoramiento.pdf'}
                    </span>
                    <button
                      onClick={() =>
                        triggerDataUrlDownload(
                          previewPlan.pdfDataUrl,
                          previewPlan.pdfFilename || 'plan_mejoramiento.pdf'
                        )
                      }
                      className="font-medium text-[#0A5EB0] hover:underline"
                    >
                      Guardar copia PDF
                    </button>
                  </div>
                  <object
                    data={previewPlan.pdfDataUrl}
                    type="application/pdf"
                    className="h-[520px] w-full rounded-lg border border-slate-300"
                  >
                    <p className="p-6 text-center text-xs text-slate-600">
                      Tu navegador no puede previsualizar el PDF incrustado. Usa el botón <strong>Descargar PDF</strong>.
                    </p>
                  </object>
                </div>
              ) : (
                <SafeBlocksPreview blocks={previewPlan.contentBlocks} />
              )}

              {/* Admin / Teacher: list of student records inside preview */}
              {!isStudent && previewPlan.records && previewPlan.records.length > 0 && (
                <div className="border-t border-slate-200 pt-4 space-y-2">
                  <h4 className="font-display text-sm font-semibold text-slate-900">
                    Seguimiento registrado ({previewPlan.records.length})
                  </h4>
                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600">
                        <tr>
                          <th className="px-3 py-2">Estudiante</th>
                          <th className="px-3 py-2 text-center">Orig.</th>
                          <th className="px-3 py-2 text-center">Final</th>
                          <th className="px-3 py-2 text-center">Confirmación</th>
                          <th className="px-3 py-2">Observaciones / Comentario</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewPlan.records.map((r) => (
                          <tr key={r.id}>
                            <td className="px-3 py-2 font-medium">{r.studentName || `Est. #${r.studentUserId}`}</td>
                            <td className="px-3 py-2 text-center font-mono text-red-700">{r.originalPeriodGrade.toFixed(2)}</td>
                            <td className="px-3 py-2 text-center font-mono font-bold">
                              {r.finalScore !== null ? r.finalScore.toFixed(2) : '—'}
                            </td>
                            <td className="px-3 py-2 text-center">{confirmationBadge(r.studentConfirmation)}</td>
                            <td className="px-3 py-2 text-[11px] text-slate-600">
                              {r.observations || '—'}
                              {r.studentComment && (
                                <div className="mt-0.5 text-amber-800">
                                  <strong>Estudiante:</strong> {r.studentComment}
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TEACHER/RECTOR PLAN EDITOR MODAL ==================== */}
      {showPlanModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-6 flex w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl max-h-[92vh]">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="font-display text-lg font-semibold text-slate-900">
                {editingPlanId ? 'Editar plan de mejoramiento' : 'Publicar plan de mejoramiento'}
              </h3>
              <button onClick={() => setShowPlanModal(false)}>
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleSavePlan} className="overflow-y-auto p-6 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Curso y asignatura asignada</label>
                  <select
                    required
                    disabled={Boolean(editingPlanId)}
                    value={planAssignmentId}
                    onChange={(e) => setPlanAssignmentId(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs disabled:bg-slate-100"
                  >
                    {availableAssignments.map((a) => (
                      <option key={a.id} value={a.id}>{a.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Plazo institucional (opcional)</label>
                  <select
                    value={planDeadlineId}
                    onChange={(e) => setPlanDeadlineId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="">Sin plazo vinculado</option>
                    {deadlines.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title} (Cierre: {d.dueDate})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Título del plan</label>
                <input
                  required
                  value={planTitle}
                  onChange={(e) => setPlanTitle(e.target.value)}
                  placeholder="Ej. Plan de mejoramiento Matemáticas Periodo 1"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              {/* Mode Switch */}
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-1">
                <button
                  type="button"
                  onClick={() => setPlanMode('EDITOR')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium ${
                    planMode === 'EDITOR' ? 'bg-white text-[#0A5EB0] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Type className="h-3.5 w-3.5" /> Editor estructurado (con imágenes)
                </button>
                <button
                  type="button"
                  onClick={() => setPlanMode('PDF')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-medium ${
                    planMode === 'PDF' ? 'bg-white text-[#0A5EB0] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Upload className="h-3.5 w-3.5" /> Subir archivo PDF
                </button>
              </div>

              {planMode === 'PDF' ? (
                <div className="rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-5 text-center space-y-2">
                  <FileText className="mx-auto h-7 w-7 text-[#0A5EB0]" />
                  <div className="text-xs text-slate-700">
                    {planPdfFilename ? (
                      <span className="font-semibold text-emerald-700">Archivo cargado: {planPdfFilename}</span>
                    ) : (
                      'Selecciona el archivo PDF del plan de mejoramiento (máx. 7 MB)'
                    )}
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">
                    <Upload className="h-3.5 w-3.5" />
                    {planPdfFilename ? 'Reemplazar PDF' : 'Seleccionar PDF'}
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      className="hidden"
                      onChange={(e) => void handlePlanPdfUpload(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>
              ) : (
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">
                      Contenido del plan (puedes usar **negrita** y *cursiva*)
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" onClick={() => setPlanBlocks((p) => [...p, newBlock('heading')])} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium hover:bg-slate-50">
                        + Título
                      </button>
                      <button type="button" onClick={() => setPlanBlocks((p) => [...p, newBlock('paragraph')])} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium hover:bg-slate-50">
                        + Párrafo
                      </button>
                      <button type="button" onClick={() => setPlanBlocks((p) => [...p, newBlock('bullets')])} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium hover:bg-slate-50">
                        <List className="h-3 w-3" /> Viñetas
                      </button>
                      <button type="button" onClick={() => setPlanBlocks((p) => [...p, newBlock('numbered')])} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium hover:bg-slate-50">
                        <ListOrdered className="h-3 w-3" /> Lista 1.2.3
                      </button>
                      <button type="button" onClick={() => setPlanBlocks((p) => [...p, newBlock('image')])} className="inline-flex items-center gap-1 rounded border border-[#C6DCF2] bg-[#EDF5FC] px-2 py-1 text-[11px] font-medium text-[#0A5EB0] hover:bg-[#dbebfa]">
                        <ImageIcon className="h-3 w-3" /> + Imagen
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {planBlocks.map((b, idx) => (
                      <div key={b.id} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold uppercase text-slate-500">
                            {b.type === 'heading'
                              ? 'Encabezado'
                              : b.type === 'paragraph'
                                ? 'Párrafo'
                                : b.type === 'bullets'
                                  ? 'Lista con viñetas'
                                  : b.type === 'numbered'
                                    ? 'Lista numerada'
                                    : 'Imagen'}
                          </span>
                          <div className="flex items-center gap-1">
                            {b.type === 'paragraph' && (
                              <>
                                <button type="button" title="Negrita" onClick={() => wrapSelection(b.id, '**')} className="rounded border border-slate-200 p-1 hover:bg-slate-50">
                                  <Bold className="h-3 w-3" />
                                </button>
                                <button type="button" title="Cursiva" onClick={() => wrapSelection(b.id, '*')} className="rounded border border-slate-200 p-1 hover:bg-slate-50">
                                  <Italic className="h-3 w-3" />
                                </button>
                              </>
                            )}
                            <button type="button" onClick={() => moveBlock(idx, -1)} disabled={idx === 0} className="rounded border border-slate-200 p-1 disabled:opacity-40">
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button type="button" onClick={() => moveBlock(idx, 1)} disabled={idx === planBlocks.length - 1} className="rounded border border-slate-200 p-1 disabled:opacity-40">
                              <ArrowDown className="h-3 w-3" />
                            </button>
                            <button type="button" onClick={() => setPlanBlocks((prev) => prev.filter((x) => x.id !== b.id))} className="rounded border border-red-200 p-1 text-red-700 hover:bg-red-50">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {b.type === 'heading' && (
                          <input
                            value={b.content || ''}
                            onChange={(e) => setPlanBlocks((prev) => prev.map((x) => (x.id === b.id ? { ...x, content: e.target.value } : x)))}
                            placeholder="Ej. Ejercicios de práctica"
                            className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
                          />
                        )}
                        {b.type === 'paragraph' && (
                          <textarea
                            ref={(el) => {
                              blockInputRefs.current[b.id] = el;
                            }}
                            rows={3}
                            value={b.content || ''}
                            onChange={(e) => setPlanBlocks((prev) => prev.map((x) => (x.id === b.id ? { ...x, content: e.target.value } : x)))}
                            placeholder="Escribe la explicación, guía o instrucciones..."
                            className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                          />
                        )}
                        {(b.type === 'bullets' || b.type === 'numbered') && (
                          <div className="space-y-1.5">
                            {(b.items || ['']).map((item, i) => (
                              <div key={i} className="flex gap-1.5">
                                <input
                                  value={item}
                                  onChange={(e) =>
                                    setPlanBlocks((prev) =>
                                      prev.map((x) =>
                                        x.id === b.id
                                          ? { ...x, items: (x.items || []).map((v, j) => (j === i ? e.target.value : v)) }
                                          : x
                                      )
                                    )
                                  }
                                  placeholder={`Ítem ${i + 1}`}
                                  className="flex-1 rounded border border-slate-300 px-2.5 py-1 text-xs"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPlanBlocks((prev) =>
                                      prev.map((x) =>
                                        x.id === b.id ? { ...x, items: (x.items || []).filter((_, j) => j !== i) } : x
                                      )
                                    )
                                  }
                                  className="text-red-600 px-1.5"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ))}
                            <button
                              type="button"
                              onClick={() =>
                                setPlanBlocks((prev) =>
                                  prev.map((x) => (x.id === b.id ? { ...x, items: [...(x.items || []), ''] } : x))
                                )
                              }
                              className="text-[11px] font-medium text-[#0A5EB0] hover:underline"
                            >
                              + Agregar ítem
                            </button>
                          </div>
                        )}
                        {b.type === 'image' && (
                          <div className="space-y-2">
                            {b.imageDataUrl ? (
                              <div className="relative rounded border border-slate-200 bg-slate-50 p-2 text-center">
                                <img src={b.imageDataUrl} alt={b.caption || 'Vista previa'} className="mx-auto max-h-48 object-contain rounded" />
                                <button
                                  type="button"
                                  onClick={() => setPlanBlocks((prev) => prev.map((x) => (x.id === b.id ? { ...x, imageDataUrl: '' } : x)))}
                                  className="mt-1.5 text-[11px] font-medium text-red-700 hover:underline"
                                >
                                  Quitar imagen
                                </button>
                              </div>
                            ) : (
                              <label className="flex cursor-pointer items-center justify-center gap-2 rounded border border-dashed border-slate-300 bg-slate-50 py-4 text-xs text-slate-600 hover:bg-slate-100">
                                <ImageIcon className="h-4 w-4 text-[#0A5EB0]" /> Subir imagen (PNG, JPG, WebP)
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp,image/gif"
                                  className="hidden"
                                  onChange={(e) => void handleBlockImageUpload(b.id, e.target.files?.[0] ?? null)}
                                />
                              </label>
                            )}
                            <input
                              value={b.caption || ''}
                              onChange={(e) => setPlanBlocks((prev) => prev.map((x) => (x.id === b.id ? { ...x, caption: e.target.value } : x)))}
                              placeholder="Pie de imagen (opcional)"
                              className="w-full rounded border border-slate-300 px-2.5 py-1 text-xs"
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Directrices del docente para evaluar posteriormente <span className="text-red-600">*</span>
                </label>
                <textarea
                  required
                  minLength={5}
                  rows={3}
                  value={planGuidelines}
                  onChange={(e) => setPlanGuidelines(e.target.value)}
                  placeholder="Explica cómo deben entregar el trabajo, fecha de sustentación y criterios de evaluación..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Criterios de evaluación (opcional)</label>
                <textarea
                  rows={2}
                  value={planCriteria}
                  onChange={(e) => setPlanCriteria(e.target.value)}
                  placeholder="Ej. Taller escrito 40% + sustentación oral 60%"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button type="button" onClick={() => setShowPlanModal(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingPlan}
                  className="rounded-lg bg-[#0A5EB0] px-5 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-60"
                >
                  {savingPlan ? 'Guardando...' : editingPlanId ? 'Guardar cambios' : 'Publicar plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== GRADING / RECOVERY RECORD MODAL ==================== */}
      {gradingStudent && activeGradingPlan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="my-6 flex w-full max-w-2xl flex-col rounded-xl border border-slate-200 bg-white shadow-2xl max-h-[92vh]">
            <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-[11px] font-medium text-[#0A5EB0]">{activeGradingPlan.title}</p>
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  {gradingStudent.fullName}
                </h3>
                <p className="text-xs text-slate-500">
                  Doc. {gradingStudent.documentNumber} · Nota original del periodo:{' '}
                  <strong className="font-mono text-red-700">{gradingStudent.finalGrade.toFixed(2)}</strong>
                </p>
              </div>
              <button onClick={() => setGradingStudent(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <form onSubmit={handleSaveRecord} className="overflow-y-auto p-6 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Nota final recuperación (1.0 – 5.0)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="1.0"
                    max="5.0"
                    value={grScore}
                    onChange={(e) => setGrScore(e.target.value)}
                    placeholder="Ej. 3.5 (deja vacío si sigue en proceso)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                  <p className="mt-1 text-[10px] text-slate-500">
                    Al guardar una nota final se notifica automáticamente al coordinador encargado.
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Evidencia de evaluación (PDF o imagen)</label>
                  <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-700 hover:bg-slate-100">
                    <Paperclip className="h-3.5 w-3.5 text-[#0A5EB0]" />
                    <span className="truncate">{grEvalFileName || 'Adjuntar archivo (opcional)'}</span>
                    <input
                      type="file"
                      accept="application/pdf,.pdf,image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => void handleEvalAttachmentUpload(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  {grEvalFileDataUrlPresent(grEvalFileUrl) && (
                    <button
                      type="button"
                      onClick={() => {
                        setGrEvalFileUrl('');
                        setGrEvalFileName('');
                      }}
                      className="mt-1 text-[10px] text-red-700 hover:underline"
                    >
                      Quitar adjunto
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Observaciones del proceso</label>
                <textarea
                  rows={2}
                  value={grObs}
                  onChange={(e) => setGrObs(e.target.value)}
                  placeholder="Describe avances, compromiso, dificultades superadas..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Descripción de la evaluación aplicada (opcional)</label>
                <input
                  value={grEvalDesc}
                  onChange={(e) => setGrEvalDesc(e.target.value)}
                  placeholder="Ej. Sustentación escrita sobre ecuaciones y gráficas"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>

              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">Momentos en que presentó el plan</span>
                  <button
                    type="button"
                    onClick={() =>
                      setGrMoments((prev) => [
                        ...prev,
                        { label: `Momento ${prev.length + 1}`, date: new Date().toISOString().slice(0, 10), note: '' },
                      ])
                    }
                    className="text-[11px] font-medium text-[#0A5EB0] hover:underline"
                  >
                    + Agregar momento
                  </button>
                </div>
                {grMoments.map((m, i) => (
                  <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-12 items-center">
                    <input
                      value={m.label}
                      onChange={(e) => setGrMoments((prev) => prev.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                      placeholder="Etiqueta (ej. Entrega 1)"
                      className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs sm:col-span-4"
                    />
                    <input
                      type="date"
                      value={m.date}
                      onChange={(e) => setGrMoments((prev) => prev.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))}
                      className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs sm:col-span-3"
                    />
                    <input
                      value={m.note || ''}
                      onChange={(e) => setGrMoments((prev) => prev.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))}
                      placeholder="Nota breve"
                      className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs sm:col-span-4"
                    />
                    <button
                      type="button"
                      onClick={() => setGrMoments((prev) => prev.filter((_, j) => j !== i))}
                      className="text-red-600 justify-self-center sm:col-span-1"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button type="button" onClick={() => setGradingStudent(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingRecord}
                  className="rounded-lg bg-[#0A5EB0] px-5 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-60"
                >
                  {savingRecord ? 'Guardando...' : 'Guardar seguimiento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== STUDENT CONFIRM / OBJECT MODAL ==================== */}
      {confirmModal && confirmModal.plan.myRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={handleSubmitStudentConfirm} className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between">
              <h3 className="font-display text-lg font-semibold text-slate-900">
                {confirmModal.status === 'CONFIRMADA'
                  ? 'Confirmar nota de recuperación'
                  : 'Objetar nota de recuperación'}
              </h3>
              <button type="button" onClick={() => setConfirmModal(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <p className="text-xs text-slate-600">
              {confirmModal.status === 'CONFIRMADA'
                ? `Estás confirmando tu nota final de ${confirmModal.plan.myRecord.finalScore?.toFixed(2)} en ${confirmModal.plan.subjectName}. Se notificará al coordinador y docente.`
                : `Indica brevemente por qué no estás conforme con tu nota de ${confirmModal.plan.myRecord.finalScore?.toFixed(2)}. Se notificará de inmediato al coordinador y docente.`}
            </p>
            <textarea
              required={confirmModal.status === 'OBJETADA'}
              minLength={confirmModal.status === 'OBJETADA' ? 5 : 0}
              rows={3}
              value={studentComment}
              onChange={(e) => setStudentComment(e.target.value)}
              placeholder={
                confirmModal.status === 'CONFIRMADA'
                  ? 'Comentario opcional...'
                  : 'Explica tu observación o solicitud de revisión...'
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmModal(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submittingConfirm}
                className={`rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60 ${
                  confirmModal.status === 'CONFIRMADA' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {submittingConfirm
                  ? 'Enviando...'
                  : confirmModal.status === 'CONFIRMADA'
                    ? 'Confirmar nota'
                    : 'Enviar objeción'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function grEvalFileDataUrlPresent(url: string): boolean {
  return Boolean(url && url.trim().length > 0);
}
