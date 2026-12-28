import { useState } from 'react';
import { BookOpen, Building2, Database, KeyRound, Link2, Pencil, Plus, RotateCcw, School, Trash2, UserCheck, Users, X } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { normalizeRole, type CanonicalRole } from '../shared/grading.ts';
import type { AcademicBootstrap, AppUser } from '../types.ts';
import { DatabaseMaintenancePanel } from './DatabaseMaintenancePanel.tsx';

type AdminTab = 'users' | 'campuses' | 'courses' | 'subjects' | 'assignments' | 'database';
type CampusItem = AcademicBootstrap['campuses'][number];
type CourseItem = AcademicBootstrap['courses'][number];
type SubjectItem = AcademicBootstrap['subjects'][number];

const SHIFT_OPTIONS = ['Mañana', 'Tarde', 'Noche', 'Única'] as const;

export function AdminAcademicView({
  bootstrap,
  user,
  onRefreshBootstrap,
}: {
  bootstrap: AcademicBootstrap;
  user: AppUser;
  onRefreshBootstrap: () => Promise<void>;
}) {
  const actorRole = normalizeRole(user.role);
  const isRector = actorRole === 'RECTOR';
  const defaultInstitutionId = bootstrap.institutions[0]?.id ?? 1;

  // Coordinator effective scopes (multi-campus & shift aware)
  const myCoordScopes =
    actorRole === 'COORDINADOR'
      ? user.coordinatorScopes && user.coordinatorScopes.length > 0
        ? user.coordinatorScopes
        : user.campusId
          ? [{ id: 0, campusId: user.campusId, shift: 'Todas' }]
          : []
      : [];

  const coordAllowedCampusIds = new Set(myCoordScopes.map((s) => s.campusId));
  const coordCanAccessCourse = (c: CourseItem) => {
    if (isRector) return true;
    return myCoordScopes.some(
      (s) =>
        s.campusId === c.campusId &&
        (s.shift === 'Todas' || s.shift.toLowerCase() === c.shift.toLowerCase())
    );
  };
  const coordCanAccessUserScope = (uCampusId: number | null | undefined, uShift: string | null | undefined) => {
    if (isRector) return true;
    if (!uCampusId) return false;
    return myCoordScopes.some(
      (s) =>
        s.campusId === uCampusId &&
        (s.shift === 'Todas' || !uShift || s.shift.toLowerCase() === uShift.toLowerCase())
    );
  };

  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [roleFilter, setRoleFilter] = useState<'ALL' | CanonicalRole>(isRector ? 'ALL' : 'ESTUDIANTE');
  const [showInactive, setShowInactive] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  // Create user form
  const [newRole, setNewRole] = useState<CanonicalRole>('ESTUDIANTE');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [documentNumber, setDocumentNumber] = useState('');
  const [password, setPassword] = useState('');
  const [campusId, setCampusId] = useState<number>(
    user.campusId ?? myCoordScopes[0]?.campusId ?? bootstrap.campuses[0]?.id ?? 1
  );
  const [shift, setShift] = useState('Mañana');
  const [courseId, setCourseId] = useState<number>(
    bootstrap.courses.find((c) => c.active && coordCanAccessCourse(c))?.id ?? 0
  );
  const [assignedCourseId, setAssignedCourseId] = useState<number>(0);

  // Edit user modal
  const [editUserTarget, setEditUserTarget] = useState<AppUser | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    firstName: '',
    lastName: '',
    documentNumber: '',
    email: '',
    role: 'ESTUDIANTE' as CanonicalRole,
    campusId: 1,
    shift: 'Mañana',
    assignedCourseId: 0,
    courseId: 0,
  });

  // Password reset / recovery modal
  const [resetTarget, setResetTarget] = useState<AppUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [issuedCode, setIssuedCode] = useState<{ code: string; expiresAt: string } | null>(null);

  // Create / Edit Course state (Rector only)
  const [newCourse, setNewCourse] = useState({
    campusId: bootstrap.campuses[0]?.id ?? 1,
    gradeId: bootstrap.grades.find((g) => g.code === '7')?.id ?? bootstrap.grades[0]?.id ?? 1,
    code: '',
    name: '',
    shift: 'Mañana',
    academicYear: 2026,
    capacity: 35,
  });
  const [editCourseTarget, setEditCourseTarget] = useState<CourseItem | null>(null);
  const [editCourseForm, setEditCourseForm] = useState({
    campusId: 1,
    gradeId: 1,
    code: '',
    name: '',
    shift: 'Mañana',
    academicYear: 2026,
    capacity: 35,
  });

  // Create / Edit Subject state (Rector only for full CRUD)
  const [newSubject, setNewSubject] = useState({
    code: '',
    name: '',
    area: 'Matemáticas',
    description: '',
  });
  const [editSubjectTarget, setEditSubjectTarget] = useState<SubjectItem | null>(null);
  const [editSubjectForm, setEditSubjectForm] = useState({
    code: '',
    name: '',
    area: '',
    description: '',
  });

  // Create / Edit Campus & Assign Courses state (Rector only for CRUD)
  const [newCampus, setNewCampus] = useState({ name: '', address: '' });
  const [editCampusTarget, setEditCampusTarget] = useState<CampusItem | null>(null);
  const [editCampusForm, setEditCampusForm] = useState({ name: '', address: '' });
  const [assignCampusTarget, setAssignCampusTarget] = useState<CampusItem | null>(null);
  const [assignCourseIds, setAssignCourseIds] = useState<number[]>([]);
  const [assignSaving, setAssignSaving] = useState(false);
  const [courseCampusFilter, setCourseCampusFilter] = useState<number>(0);

  // Teacher academic assignments & Coordinator scope assignments state
  const activeTeachers = bootstrap.users.filter((u) => u.active && normalizeRole(u.role) === 'DOCENTE');
  const activeCoordinators = bootstrap.users.filter((u) => u.active && normalizeRole(u.role) === 'COORDINADOR');
  const [asgTeacherId, setAsgTeacherId] = useState<number>(0);
  const [asgCourseId, setAsgCourseId] = useState<number>(0);
  const [asgSubjectId, setAsgSubjectId] = useState<number>(0);
  const [asgFilterCourseId, setAsgFilterCourseId] = useState<number>(0);
  const [asgFilterTeacherId, setAsgFilterTeacherId] = useState<number>(0);
  const [coordAssignUserId, setCoordAssignUserId] = useState<number>(0);
  const [coordAssignCampusId, setCoordAssignCampusId] = useState<number>(bootstrap.campuses[0]?.id ?? 1);
  const [coordAssignShift, setCoordAssignShift] = useState<string>('Mañana');

  // In-app delete confirmation modal (avoids window.confirm)
  const [confirmDelete, setConfirmDelete] = useState<
    | { type: 'user'; id: number; label: string }
    | { type: 'campus'; id: number; label: string }
    | { type: 'course'; id: number; label: string }
    | { type: 'subject'; id: number; label: string }
    | null
  >(null);

  const clearFeedback = () => {
    setError('');
    setMsg('');
  };

  // ---------- USER HANDLERS ----------
  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const res = await authFetch('/api/academic/users', {
      method: 'POST',
      body: JSON.stringify({
        role: isRector ? newRole : 'ESTUDIANTE',
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        documentNumber: documentNumber.trim(),
        password: password || undefined,
        campusId: isRector
          ? campusId
          : (bootstrap.courses.find((c) => c.id === courseId)?.campusId ?? myCoordScopes[0]?.campusId ?? user.campusId),
        shift: isRector
          ? shift
          : (bootstrap.courses.find((c) => c.id === courseId)?.shift ?? shift),
        courseId: (!isRector || newRole === 'ESTUDIANTE') && courseId ? courseId : undefined,
        assignedCourseId: isRector && newRole === 'DOCENTE' ? (assignedCourseId || null) : undefined,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo crear el usuario.');
      return;
    }
    setMsg(`Usuario ${json.fullName} creado correctamente.`);
    setFirstName('');
    setLastName('');
    setDocumentNumber('');
    setPassword('');
    await onRefreshBootstrap();
  };

  const openEditUser = (u: AppUser) => {
    const enr = bootstrap.enrollments.find((e) => e.studentUserId === u.id && e.status === 'ACTIVA' && e.active);
    setEditUserTarget(u);
    setEditUserForm({
      firstName: u.firstName || u.fullName.split(/\s+/)[0] || '',
      lastName: u.lastName || u.fullName.split(/\s+/).slice(1).join(' ') || '',
      documentNumber: u.documentNumber || '',
      email: u.email || '',
      role: normalizeRole(u.role),
      campusId: u.campusId ?? bootstrap.campuses[0]?.id ?? 1,
      shift: u.shift || 'Mañana',
      assignedCourseId: u.assignedCourseId ?? 0,
      courseId: enr?.courseId ?? 0,
    });
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editUserTarget) return;
    clearFeedback();
    const targetRole = isRector ? editUserForm.role : normalizeRole(editUserTarget.role);
    const body: Record<string, unknown> = {
      firstName: editUserForm.firstName.trim(),
      lastName: editUserForm.lastName.trim(),
      documentNumber: editUserForm.documentNumber.trim(),
      email: editUserForm.email.trim(),
      shift: editUserForm.shift,
    };
    if (isRector) {
      body.role = targetRole;
      body.campusId = editUserForm.campusId || null;
      body.assignedCourseId = targetRole === 'DOCENTE' ? (editUserForm.assignedCourseId || null) : null;
    }
    if (targetRole === 'ESTUDIANTE' && editUserForm.courseId) {
      body.courseId = editUserForm.courseId;
    }

    const res = await authFetch(`/api/academic/users/${editUserTarget.id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo actualizar el usuario.');
      return;
    }
    setMsg(`Usuario ${json.fullName} actualizado correctamente.`);
    setEditUserTarget(null);
    await onRefreshBootstrap();
  };

  const handleReactivateUser = async (u: AppUser) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/users/${u.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: true }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo reactivar el usuario.');
      return;
    }
    setMsg(`Cuenta de ${u.fullName} reactivada.`);
    await onRefreshBootstrap();
  };

  const handleDirectReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    clearFeedback();
    const res = await authFetch(`/api/users/${resetTarget.id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword: resetPassword, reason: `Restablecido por ${actorRole}` }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo restablecer la clave.');
      return;
    }
    setMsg(json.message);
    setResetPassword('');
    setResetTarget(null);
  };

  const handleIssueRecoveryCode = async () => {
    if (!resetTarget) return;
    clearFeedback();
    const res = await authFetch(`/api/users/${resetTarget.id}/issue-recovery-code`, { method: 'POST' });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo emitir código.');
      return;
    }
    setIssuedCode({ code: json.recoveryCode, expiresAt: json.expiresAt });
  };

  // ---------- COURSE HANDLERS ----------
  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const res = await authFetch('/api/academic/courses', {
      method: 'POST',
      body: JSON.stringify({
        campusId: newCourse.campusId,
        gradeId: newCourse.gradeId,
        code: newCourse.code.trim().toUpperCase(),
        name: newCourse.name.trim(),
        shift: newCourse.shift,
        academicYear: Number(newCourse.academicYear),
        capacity: Number(newCourse.capacity),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo crear el curso.');
      return;
    }
    setMsg(`Curso ${json.code} — ${json.name} creado correctamente.`);
    setNewCourse((prev) => ({ ...prev, code: '', name: '' }));
    await onRefreshBootstrap();
  };

  const openEditCourse = (c: CourseItem) => {
    setEditCourseTarget(c);
    setEditCourseForm({
      campusId: c.campusId,
      gradeId: c.gradeId,
      code: c.code,
      name: c.name,
      shift: c.shift,
      academicYear: c.academicYear,
      capacity: c.capacity,
    });
  };

  const handleSaveCourseEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCourseTarget) return;
    clearFeedback();
    const res = await authFetch(`/api/academic/courses/${editCourseTarget.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        campusId: editCourseForm.campusId,
        gradeId: editCourseForm.gradeId,
        code: editCourseForm.code.trim().toUpperCase(),
        name: editCourseForm.name.trim(),
        shift: editCourseForm.shift,
        academicYear: Number(editCourseForm.academicYear),
        capacity: Number(editCourseForm.capacity),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo actualizar el curso.');
      return;
    }
    setMsg(`Curso ${json.code} actualizado correctamente.`);
    setEditCourseTarget(null);
    await onRefreshBootstrap();
  };

  const handleReactivateCourse = async (c: CourseItem) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/courses/${c.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: true }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo reactivar el curso.');
      return;
    }
    setMsg(`Curso ${c.code} reactivado.`);
    await onRefreshBootstrap();
  };

  // ---------- SUBJECT HANDLERS ----------
  const handleCreateSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const res = await authFetch('/api/academic/subjects', {
      method: 'POST',
      body: JSON.stringify({
        institutionId: defaultInstitutionId,
        code: newSubject.code.trim().toUpperCase(),
        name: newSubject.name.trim(),
        area: newSubject.area.trim(),
        description: newSubject.description.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo crear la materia.');
      return;
    }
    setMsg(`Materia ${json.name} (${json.code}) creada correctamente.`);
    setNewSubject({ code: '', name: '', area: 'Matemáticas', description: '' });
    await onRefreshBootstrap();
  };

  const openEditSubject = (s: SubjectItem) => {
    setEditSubjectTarget(s);
    setEditSubjectForm({
      code: s.code,
      name: s.name,
      area: s.area,
      description: s.description || '',
    });
  };

  const handleSaveSubjectEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editSubjectTarget) return;
    clearFeedback();
    const res = await authFetch(`/api/academic/subjects/${editSubjectTarget.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        code: editSubjectForm.code.trim().toUpperCase(),
        name: editSubjectForm.name.trim(),
        area: editSubjectForm.area.trim(),
        description: editSubjectForm.description.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo actualizar la materia.');
      return;
    }
    setMsg(`Materia ${json.name} actualizada correctamente.`);
    setEditSubjectTarget(null);
    await onRefreshBootstrap();
  };

  const handleReactivateSubject = async (s: SubjectItem) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/subjects/${s.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: true }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo reactivar la materia.');
      return;
    }
    setMsg(`Materia ${s.name} reactivada.`);
    await onRefreshBootstrap();
  };

  // ---------- CAMPUS HANDLERS ----------
  const handleCreateCampus = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const res = await authFetch('/api/academic/campuses', {
      method: 'POST',
      body: JSON.stringify({
        institutionId: defaultInstitutionId,
        name: newCampus.name.trim(),
        address: newCampus.address.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo crear la sede.');
      return;
    }
    setMsg(`Sede "${json.name}" creada correctamente.`);
    setNewCampus({ name: '', address: '' });
    await onRefreshBootstrap();
  };

  const openEditCampus = (cm: CampusItem) => {
    setEditCampusTarget(cm);
    setEditCampusForm({ name: cm.name, address: cm.address || '' });
  };

  const handleSaveCampusEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCampusTarget) return;
    clearFeedback();
    const res = await authFetch(`/api/academic/campuses/${editCampusTarget.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: editCampusForm.name.trim(),
        address: editCampusForm.address.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo actualizar la sede.');
      return;
    }
    setMsg(`Sede "${json.name}" actualizada correctamente.`);
    setEditCampusTarget(null);
    await onRefreshBootstrap();
  };

  const handleReactivateCampus = async (cm: CampusItem) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/campuses/${cm.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: true }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo reactivar la sede.');
      return;
    }
    setMsg(`Sede "${cm.name}" reactivada.`);
    await onRefreshBootstrap();
  };

  const openAssignCourses = (cm: CampusItem) => {
    setAssignCampusTarget(cm);
    setAssignCourseIds([]);
  };

  const toggleAssignCourse = (id: number) => {
    setAssignCourseIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleSaveAssignCourses = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignCampusTarget || assignCourseIds.length === 0) return;
    clearFeedback();
    setAssignSaving(true);
    try {
      const res = await authFetch(`/api/academic/campuses/${assignCampusTarget.id}/assign-courses`, {
        method: 'POST',
        body: JSON.stringify({ courseIds: assignCourseIds }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'No se pudieron asignar los cursos a la sede.');
        return;
      }
      setMsg(`${assignCourseIds.length} curso(s) asignado(s) correctamente a "${assignCampusTarget.name}".`);
      setAssignCampusTarget(null);
      setAssignCourseIds([]);
      await onRefreshBootstrap();
    } finally {
      setAssignSaving(false);
    }
  };

  // ---------- ASSIGNMENTS & DIRECTOR HANDLERS ----------
  const handleCreateTeacherAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const tId = asgTeacherId || activeTeachers[0]?.id || 0;
    const cId = asgCourseId || bootstrap.courses.find((c) => c.active && coordCanAccessCourse(c))?.id || 0;
    const sId = asgSubjectId || bootstrap.subjects.find((s) => s.active)?.id || 0;
    if (!tId || !cId || !sId) {
      setError('Selecciona docente, curso y materia para crear la asignación.');
      return;
    }
    const res = await authFetch('/api/academic/assignments', {
      method: 'POST',
      body: JSON.stringify({
        teacherUserId: tId,
        courseId: cId,
        subjectId: sId,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo asignar el docente al curso y materia.');
      return;
    }
    setMsg('Asignación académica registrada correctamente.');
    await onRefreshBootstrap();
  };

  const handleRemoveTeacherAssignment = async (assignmentId: number) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/assignments/${assignmentId}`, { method: 'DELETE' });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo retirar la asignación académica.');
      return;
    }
    setMsg('Asignación académica retirada correctamente.');
    await onRefreshBootstrap();
  };

  const handleSetCourseDirector = async (targetCourseId: number, teacherUserId: number | null) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/courses/${targetCourseId}/director`, {
      method: 'PATCH',
      body: JSON.stringify({ teacherUserId }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo actualizar la dirección de curso.');
      return;
    }
    setMsg(teacherUserId ? 'Director de curso actualizado correctamente.' : 'Dirección de curso retirada.');
    await onRefreshBootstrap();
  };

  const handleAddCoordinatorScope = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cUserId = coordAssignUserId || activeCoordinators[0]?.id || 0;
    const cCampusId = coordAssignCampusId || bootstrap.campuses.find((cm) => cm.active)?.id || 0;
    if (!cUserId || !cCampusId) {
      setError('Selecciona un coordinador y una sede.');
      return;
    }
    const res = await authFetch('/api/academic/coordinator-assignments', {
      method: 'POST',
      body: JSON.stringify({
        coordinatorUserId: cUserId,
        campusId: cCampusId,
        shift: coordAssignShift,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo asignar la sede y jornada al coordinador.');
      return;
    }
    setMsg('Sede y jornada asignadas al coordinador correctamente.');
    await onRefreshBootstrap();
  };

  const handleRemoveCoordinatorScope = async (id: number) => {
    clearFeedback();
    const res = await authFetch(`/api/academic/coordinator-assignments/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo retirar la asignación del coordinador.');
      return;
    }
    setMsg('Sede / jornada retirada del coordinador.');
    await onRefreshBootstrap();
  };

  // ---------- DELETE CONFIRMATION ----------
  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    clearFeedback();
    const endpoint =
      confirmDelete.type === 'user'
        ? `/api/academic/users/${confirmDelete.id}`
        : confirmDelete.type === 'campus'
          ? `/api/academic/campuses/${confirmDelete.id}`
          : confirmDelete.type === 'course'
            ? `/api/academic/courses/${confirmDelete.id}`
            : `/api/academic/subjects/${confirmDelete.id}`;
    const res = await authFetch(endpoint, { method: 'DELETE' });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || 'No se pudo eliminar el registro.');
      setConfirmDelete(null);
      return;
    }
    setMsg(`${confirmDelete.label} desactivado correctamente.`);
    setConfirmDelete(null);
    await onRefreshBootstrap();
  };

  // ---------- FILTERED LISTS ----------
  const q = searchQuery.trim().toLowerCase();

  const visibleUsers = bootstrap.users.filter((u) => {
    if (!showInactive && !u.active) return false;
    const r = normalizeRole(u.role);
    if (!isRector && r !== 'ESTUDIANTE' && r !== 'DOCENTE') return false;
    if (roleFilter !== 'ALL' && r !== roleFilter) return false;
    if (q) {
      const hay = `${u.fullName} ${u.documentNumber} ${u.email}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const visibleCampuses = bootstrap.campuses.filter((cm) => {
    if (!showInactive && !cm.active) return false;
    if (!isRector && !coordAllowedCampusIds.has(cm.id)) return false;
    if (q) {
      const hay = `${cm.name} ${cm.address || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const visibleCourses = bootstrap.courses.filter((c) => {
    if (!showInactive && !c.active) return false;
    if (!isRector && !coordCanAccessCourse(c)) return false;
    if (courseCampusFilter && c.campusId !== courseCampusFilter) return false;
    if (q) {
      const hay = `${c.code} ${c.name} ${c.shift}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const visibleSubjects = bootstrap.subjects.filter((s) => {
    if (!showInactive && !s.active) return false;
    if (q) {
      const hay = `${s.code} ${s.name} ${s.area} ${s.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const canManageTargetUser = (target: AppUser) => {
    if (isRector) return true;
    if (normalizeRole(target.role) !== 'ESTUDIANTE') return false;
    const enr = bootstrap.enrollments.find((e) => e.studentUserId === target.id && e.status === 'ACTIVA' && e.active);
    const stuCourse = enr ? bootstrap.courses.find((c) => c.id === enr.courseId) : null;
    if (stuCourse) return coordCanAccessCourse(stuCourse);
    return coordCanAccessUserScope(target.campusId, target.shift);
  };

  const editStudentCurrentCourse = editUserTarget
    ? bootstrap.courses.find(
        (c) =>
          c.id ===
          bootstrap.enrollments.find((e) => e.studentUserId === editUserTarget.id && e.status === 'ACTIVA' && e.active)
            ?.courseId
      )
    : null;

  const allowedEditCourses = bootstrap.courses.filter((c) => {
    if (!c.active) return false;
    if (isRector) return true;
    if (!coordCanAccessCourse(c)) return false;
    if (editStudentCurrentCourse && c.shift.toLowerCase() !== editStudentCurrentCourse.shift.toLowerCase()) return false;
    return true;
  });

  const scopedActiveCourses = bootstrap.courses.filter((c) => c.active && coordCanAccessCourse(c));
  const visibleAssignments = bootstrap.teacherAssignments.filter((a) => {
    if (!a.active) return false;
    const c = bootstrap.courses.find((x) => x.id === a.courseId);
    if (!c || !coordCanAccessCourse(c)) return false;
    if (asgFilterCourseId && a.courseId !== asgFilterCourseId) return false;
    if (asgFilterTeacherId && a.teacherUserId !== asgFilterTeacherId) return false;
    if (q) {
      const t = bootstrap.users.find((u) => u.id === a.teacherUserId);
      const s = bootstrap.subjects.find((x) => x.id === a.subjectId);
      const hay = `${t?.fullName ?? ''} ${c.code} ${c.name} ${s?.name ?? ''} ${s?.area ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <p className="text-xs font-medium text-slate-500">
            {isRector
              ? 'Administración integral de Rectoría: usuarios, sedes, cursos, materias y base de datos'
              : 'Gestión de Coordinación: estudiantes de tu sede (consulta de sedes, cursos y materias)'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900">
            {isRector ? 'Gestión institucional y base de datos' : 'Gestión de usuarios, sedes, cursos y materias'}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setActiveTab('users');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${
              activeTab === 'users' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Users className="h-3.5 w-3.5" /> Usuarios ({bootstrap.users.filter((u) => u.active && (isRector || normalizeRole(u.role) === 'ESTUDIANTE' || normalizeRole(u.role) === 'DOCENTE')).length})
          </button>
          <button
            onClick={() => {
              setActiveTab('campuses');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${
              activeTab === 'campuses' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" /> Sedes ({bootstrap.campuses.filter((cm) => cm.active && (isRector || coordAllowedCampusIds.has(cm.id))).length})
          </button>
          <button
            onClick={() => {
              setActiveTab('courses');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${
              activeTab === 'courses' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <School className="h-3.5 w-3.5" /> Cursos ({scopedActiveCourses.length})
          </button>
          <button
            onClick={() => {
              setActiveTab('subjects');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${
              activeTab === 'subjects' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" /> Materias ({bootstrap.subjects.filter((s) => s.active).length})
          </button>
          <button
            onClick={() => {
              setActiveTab('assignments');
              setSearchQuery('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${
              activeTab === 'assignments' ? 'bg-[#0A5EB0] text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" /> Asignaciones ({visibleAssignments.length})
          </button>
          {isRector && (
            <button
              onClick={() => {
                setActiveTab('database');
                setSearchQuery('');
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium ${
                activeTab === 'database' ? 'bg-[#1A2B6D] text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Database className="h-3.5 w-3.5" /> Base de datos
            </button>
          )}
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">{error}</div>}
      {msg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">{msg}</div>}

      {/* Shared Search + Show Inactive bar */}
      {activeTab !== 'database' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeTab === 'users'
                ? 'Buscar por nombre, documento o correo...'
                : activeTab === 'campuses'
                  ? 'Buscar sede por nombre o dirección...'
                  : activeTab === 'courses'
                    ? 'Buscar curso por código, nombre o jornada...'
                    : activeTab === 'assignments'
                      ? 'Buscar por docente, curso, materia o área...'
                      : 'Buscar materia por código, nombre o área...'
            }
            className="w-full max-w-sm rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#0A5EB0] focus:outline-none"
          />
          {activeTab !== 'assignments' && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
                className="rounded border-slate-300 text-[#0A5EB0]"
              />
              Mostrar registros inactivos / eliminados
            </label>
          )}
        </div>
      )}

      {/* ================= TAB: USUARIOS ================= */}
      {activeTab === 'users' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {isRector ? 'Agregar estudiante, docente o coordinador' : 'Agregar estudiante a tu sede'}
            </h2>
            <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {isRector && (
                <select value={newRole} onChange={(e) => setNewRole(e.target.value as CanonicalRole)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  <option value="ESTUDIANTE">Estudiante</option>
                  <option value="DOCENTE">Docente</option>
                  <option value="COORDINADOR">Coordinador</option>
                </select>
              )}
              <input required value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Nombres" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Apellidos" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} placeholder="Número de documento" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Clave inicial (mín. 6, cifrada)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />

              {isRector && (
                <select value={campusId} onChange={(e) => setCampusId(Number(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  {bootstrap.campuses.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}

              {(!isRector || newRole !== 'COORDINADOR') && (
                <select value={shift} onChange={(e) => setShift(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  <option value="Mañana">Jornada Mañana</option>
                  <option value="Tarde">Jornada Tarde</option>
                  <option value="Noche">Jornada Noche</option>
                  <option value="Única">Jornada Única</option>
                </select>
              )}

              {(!isRector || newRole === 'ESTUDIANTE') && (
                <select value={courseId} onChange={(e) => setCourseId(Number(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  {scopedActiveCourses.map((c) => {
                    const cm = bootstrap.campuses.find((cp) => cp.id === c.campusId);
                    return (
                      <option key={c.id} value={c.id}>
                        Curso {c.code} · {cm?.name ?? 'Sede'} ({c.shift})
                      </option>
                    );
                  })}
                </select>
              )}

              {isRector && newRole === 'DOCENTE' && (
                <select value={assignedCourseId} onChange={(e) => setAssignedCourseId(Number(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  <option value={0}>Sin dirección de curso</option>
                  {bootstrap.courses
                    .filter((c) => c.active)
                    .map((c) => {
                      const cm = bootstrap.campuses.find((cp) => cp.id === c.campusId);
                      return (
                        <option key={c.id} value={c.id}>
                          Dir. curso {c.code} ({cm?.name ?? 'Sede'} · {c.shift})
                        </option>
                      );
                    })}
                </select>
              )}

              <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">
                <Plus className="h-3.5 w-3.5" /> Registrar usuario
              </button>
            </form>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Directorio ({visibleUsers.length})
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {(['ALL', 'ESTUDIANTE', 'DOCENTE', 'COORDINADOR', 'RECTOR'] as const)
                  .filter((r) => isRector || r === 'ESTUDIANTE' || r === 'DOCENTE')
                  .map((r) => (
                    <button
                      key={r}
                      onClick={() => setRoleFilter(r)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium ${roleFilter === r ? 'bg-[#EDF5FC] text-[#0A5EB0]' : 'text-slate-600 hover:bg-slate-50'}`}
                    >
                      {r === 'ALL' ? 'Todos' : r}
                    </button>
                  ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Nombre completo</th>
                    <th className="px-3 py-3">Documento</th>
                    <th className="px-3 py-3">Cargo</th>
                    <th className="px-3 py-3">Sede</th>
                    <th className="px-3 py-3">Jornada / Dirección</th>
                    <th className="px-3 py-3">Estado</th>
                    <th className="px-5 py-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleUsers.map((u) => {
                    const campus = bootstrap.campuses.find((c) => c.id === u.campusId);
                    const directedCourse = u.assignedCourseId
                      ? bootstrap.courses.find((c) => c.id === u.assignedCourseId)
                      : null;
                    const enr = bootstrap.enrollments.find((e) => e.studentUserId === u.id && e.status === 'ACTIVA');
                    const course = enr ? bootstrap.courses.find((c) => c.id === enr.courseId) : null;
                    const manageable = canManageTargetUser(u);
                    return (
                      <tr key={u.id} className={`hover:bg-slate-50 ${!u.active ? 'opacity-60' : ''}`}>
                        <td className="px-5 py-3 font-medium text-slate-900">{u.fullName}</td>
                        <td className="px-3 py-3 font-mono text-slate-600">{u.documentNumber}</td>
                        <td className="px-3 py-3 font-medium text-[#1A2B6D]">{normalizeRole(u.role)}</td>
                        <td className="px-3 py-3 text-slate-600">
                          {normalizeRole(u.role) === 'COORDINADOR' ? (
                            <div className="flex flex-wrap gap-1">
                              {(u.coordinatorScopes && u.coordinatorScopes.length > 0)
                                ? u.coordinatorScopes.map((sc) => {
                                    const cm = bootstrap.campuses.find((x) => x.id === sc.campusId);
                                    return (
                                      <span key={`${sc.id}-${sc.campusId}-${sc.shift}`} className="rounded bg-[#EDF5FC] px-1.5 py-0.5 text-[11px] font-medium text-[#1A2B6D]">
                                        {cm?.name ?? `Sede ${sc.campusId}`} · {sc.shift}
                                      </span>
                                    );
                                  })
                                : (
                                  <span className="text-slate-500">{campus?.name ?? 'Sin sede asignada'}</span>
                                )}
                            </div>
                          ) : (
                            campus?.name ?? 'Institucional'
                          )}
                        </td>
                        <td className="px-3 py-3 text-slate-600">
                          {normalizeRole(u.role) === 'ESTUDIANTE'
                            ? `Curso ${course?.code ?? '—'} · ${course?.shift ?? u.shift}`
                            : normalizeRole(u.role) === 'DOCENTE'
                              ? directedCourse
                                ? `Dir. curso ${directedCourse.code} · ${u.shift}`
                                : `Sin dirección de curso · ${u.shift}`
                              : normalizeRole(u.role) === 'COORDINADOR'
                                ? `${(u.coordinatorScopes?.length ?? 0)} asignación(es)`
                                : 'Institucional'}
                        </td>
                        <td className="px-3 py-3">
                          <span className={`font-medium ${u.active ? 'text-emerald-700' : 'text-slate-500'}`}>
                            {u.active ? 'Activo' : 'Inactivo'}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right whitespace-nowrap space-x-3">
                          {manageable && (
                            <>
                              <button
                                onClick={() => openEditUser(u)}
                                className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline"
                              >
                                <Pencil className="h-3.5 w-3.5" /> Editar
                              </button>
                              <button
                                onClick={() => {
                                  setResetTarget(u);
                                  setIssuedCode(null);
                                  setResetPassword('');
                                }}
                                className="inline-flex items-center gap-1 text-[#1A2B6D] hover:underline"
                              >
                                <KeyRound className="h-3.5 w-3.5" /> Clave
                              </button>
                              {u.active ? (
                                u.id !== user.id && (
                                  <button
                                    onClick={() => setConfirmDelete({ type: 'user', id: u.id, label: `Usuario ${u.fullName}` })}
                                    className="inline-flex items-center gap-1 text-red-700 hover:underline"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" /> Eliminar
                                  </button>
                                )
                              ) : (
                                <button
                                  onClick={() => handleReactivateUser(u)}
                                  className="inline-flex items-center gap-1 text-emerald-700 hover:underline"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" /> Reactivar
                                </button>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB: SEDES ================= */}
      {activeTab === 'campuses' && (
        <div className="space-y-6">
          {isRector ? (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="font-display text-base font-semibold text-slate-900">Agregar nueva sede educativa</h2>
              <form onSubmit={handleCreateCampus} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input
                  required
                  minLength={2}
                  value={newCampus.name}
                  onChange={(e) => setNewCampus((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Nombre de la sede (ej. Sede El Carmen)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  value={newCampus.address}
                  onChange={(e) => setNewCampus((p) => ({ ...p, address: e.target.value }))}
                  placeholder="Dirección o ubicación en Melgar (opcional)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]"
                >
                  <Plus className="h-3.5 w-3.5" /> Registrar sede
                </button>
              </form>
            </div>
          ) : (
            <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-4 py-3 text-xs text-[#1A2B6D]">
              Vista de solo lectura de tu sede educativa. Solo el Rector puede crear, modificar, eliminar sedes o reasignar cursos entre sedes.
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Sedes registradas ({visibleCampuses.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Nombre de la sede</th>
                    <th className="px-3 py-3">Dirección</th>
                    <th className="px-3 py-3">Cursos asignados</th>
                    <th className="px-3 py-3">Estudiantes</th>
                    <th className="px-3 py-3">Estado</th>
                    {isRector && <th className="px-5 py-3 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleCampuses.map((cm) => {
                    const campusCourses = bootstrap.courses.filter((c) => c.campusId === cm.id && c.active);
                    const courseIdSet = new Set(campusCourses.map((c) => c.id));
                    const studentsCount = bootstrap.enrollments.filter(
                      (e) => e.status === 'ACTIVA' && e.active && courseIdSet.has(e.courseId)
                    ).length;
                    return (
                      <tr key={cm.id} className={`hover:bg-slate-50 ${!cm.active ? 'opacity-60' : ''}`}>
                        <td className="px-5 py-3 font-medium text-slate-900">{cm.name}</td>
                        <td className="px-3 py-3 text-slate-600">{cm.address || '—'}</td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold text-[#1A2B6D]">{campusCourses.length}</span>
                            {campusCourses.slice(0, 5).map((c) => (
                              <span key={c.id} className="rounded bg-[#EDF5FC] px-1.5 py-0.5 font-mono text-[11px] text-[#0A5EB0]">
                                {c.code}
                              </span>
                            ))}
                            {campusCourses.length > 5 && (
                              <span className="text-[11px] text-slate-500">+{campusCourses.length - 5}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 font-mono text-slate-600">{studentsCount}</td>
                        <td className="px-3 py-3">
                          <span className={`font-medium ${cm.active ? 'text-emerald-700' : 'text-slate-500'}`}>
                            {cm.active ? 'Activa' : 'Inactiva'}
                          </span>
                        </td>
                        {isRector && (
                          <td className="px-5 py-3 text-right whitespace-nowrap space-x-3">
                            {cm.active && (
                              <button
                                onClick={() => openAssignCourses(cm)}
                                className="inline-flex items-center gap-1 text-[#1A2B6D] hover:underline"
                              >
                                <Link2 className="h-3.5 w-3.5" /> Asignar cursos
                              </button>
                            )}
                            <button
                              onClick={() => openEditCampus(cm)}
                              className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline"
                            >
                              <Pencil className="h-3.5 w-3.5" /> Editar
                            </button>
                            {cm.active ? (
                              <button
                                onClick={() => setConfirmDelete({ type: 'campus', id: cm.id, label: `Sede "${cm.name}"` })}
                                className="inline-flex items-center gap-1 text-red-700 hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Eliminar
                              </button>
                            ) : (
                              <button
                                onClick={() => handleReactivateCampus(cm)}
                                className="inline-flex items-center gap-1 text-emerald-700 hover:underline"
                              >
                                <RotateCcw className="h-3.5 w-3.5" /> Reactivar
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {visibleCampuses.length === 0 && (
                    <tr>
                      <td colSpan={isRector ? 6 : 5} className="px-5 py-8 text-center text-xs text-slate-500">
                        No hay sedes que coincidan con el filtro.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB: CURSOS ================= */}
      {activeTab === 'courses' && (
        <div className="space-y-6">
          {isRector ? (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="font-display text-base font-semibold text-slate-900">Agregar nuevo curso</h2>
              <form onSubmit={handleCreateCourse} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <select value={newCourse.campusId} onChange={(e) => setNewCourse((p) => ({ ...p, campusId: Number(e.target.value) }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  {bootstrap.campuses.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <select value={newCourse.gradeId} onChange={(e) => setNewCourse((p) => ({ ...p, gradeId: Number(e.target.value) }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  {bootstrap.grades.filter((g) => g.active).map((g) => <option key={g.id} value={g.id}>Grado {g.code}° ({g.name})</option>)}
                </select>
                <input required value={newCourse.code} onChange={(e) => setNewCourse((p) => ({ ...p, code: e.target.value }))} placeholder="Código (ej. 706)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input required value={newCourse.name} onChange={(e) => setNewCourse((p) => ({ ...p, name: e.target.value }))} placeholder="Nombre (ej. Séptimo 706)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <select value={newCourse.shift} onChange={(e) => setNewCourse((p) => ({ ...p, shift: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs">
                  <option value="Mañana">Jornada Mañana</option>
                  <option value="Tarde">Jornada Tarde</option>
                  <option value="Noche">Jornada Noche</option>
                  <option value="Única">Jornada Única</option>
                </select>
                <input required type="number" min={2000} max={2100} value={newCourse.academicYear} onChange={(e) => setNewCourse((p) => ({ ...p, academicYear: Number(e.target.value) }))} placeholder="Año académico" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input required type="number" min={1} max={100} value={newCourse.capacity} onChange={(e) => setNewCourse((p) => ({ ...p, capacity: Number(e.target.value) }))} placeholder="Capacidad" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">
                  <Plus className="h-3.5 w-3.5" /> Registrar curso
                </button>
              </form>
            </div>
          ) : (
            <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-4 py-3 text-xs text-[#1A2B6D]">
              Vista de solo lectura de los cursos de tu sede. Solo el Rector puede crear, modificar, eliminar o importar cursos.
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Cursos registrados ({visibleCourses.length})
              </h2>
              {isRector && (
                <select
                  value={courseCampusFilter}
                  onChange={(e) => setCourseCampusFilter(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value={0}>Todas las sedes</option>
                  {bootstrap.campuses.map((cm) => (
                    <option key={cm.id} value={cm.id}>
                      {cm.name}{!cm.active ? ' (Inactiva)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Código</th>
                    <th className="px-3 py-3">Nombre</th>
                    <th className="px-3 py-3">Grado</th>
                    <th className="px-3 py-3">Sede</th>
                    <th className="px-3 py-3">Jornada</th>
                    <th className="px-3 py-3">Año / Cupo</th>
                    <th className="px-3 py-3">Estudiantes</th>
                    <th className="px-3 py-3">Estado</th>
                    {isRector && <th className="px-5 py-3 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleCourses.map((c) => {
                    const campus = bootstrap.campuses.find((cm) => cm.id === c.campusId);
                    const grade = bootstrap.grades.find((g) => g.id === c.gradeId);
                    const enrolledCount = bootstrap.enrollments.filter((e) => e.courseId === c.id && e.status === 'ACTIVA' && e.active).length;
                    return (
                      <tr key={c.id} className={`hover:bg-slate-50 ${!c.active ? 'opacity-60' : ''}`}>
                        <td className="px-5 py-3 font-mono font-semibold text-[#1A2B6D]">{c.code}</td>
                        <td className="px-3 py-3 font-medium text-slate-900">{c.name}</td>
                        <td className="px-3 py-3 text-slate-600">Grado {grade?.code ?? '—'}°</td>
                        <td className="px-3 py-3 text-slate-600">{campus?.name ?? '—'}</td>
                        <td className="px-3 py-3 text-slate-600">{c.shift}</td>
                        <td className="px-3 py-3 font-mono text-slate-600">{c.academicYear} · {c.capacity}</td>
                        <td className="px-3 py-3 font-mono text-slate-600">{enrolledCount}</td>
                        <td className="px-3 py-3">
                          <span className={`font-medium ${c.active ? 'text-emerald-700' : 'text-slate-500'}`}>
                            {c.active ? 'Activo' : 'Inactivo'}
                          </span>
                        </td>
                        {isRector && (
                          <td className="px-5 py-3 text-right whitespace-nowrap space-x-3">
                            <button onClick={() => openEditCourse(c)} className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline">
                              <Pencil className="h-3.5 w-3.5" /> Editar
                            </button>
                            {c.active ? (
                              <button
                                onClick={() => setConfirmDelete({ type: 'course', id: c.id, label: `Curso ${c.code} — ${c.name}` })}
                                className="inline-flex items-center gap-1 text-red-700 hover:underline"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Eliminar
                              </button>
                            ) : (
                              <button onClick={() => handleReactivateCourse(c)} className="inline-flex items-center gap-1 text-emerald-700 hover:underline">
                                <RotateCcw className="h-3.5 w-3.5" /> Reactivar
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB: MATERIAS ================= */}
      {activeTab === 'subjects' && (
        <div className="space-y-6">
          {isRector ? (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
              <h2 className="font-display text-base font-semibold text-slate-900">Agregar nueva materia</h2>
              <form onSubmit={handleCreateSubject} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <input required value={newSubject.code} onChange={(e) => setNewSubject((p) => ({ ...p, code: e.target.value }))} placeholder="Código (ej. MAT-7)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input required value={newSubject.name} onChange={(e) => setNewSubject((p) => ({ ...p, name: e.target.value }))} placeholder="Nombre de la materia" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input required value={newSubject.area} onChange={(e) => setNewSubject((p) => ({ ...p, area: e.target.value }))} placeholder="Área (ej. Matemáticas)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input value={newSubject.description} onChange={(e) => setNewSubject((p) => ({ ...p, description: e.target.value }))} placeholder="Descripción (opcional)" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] sm:w-fit">
                  <Plus className="h-3.5 w-3.5" /> Registrar materia
                </button>
              </form>
            </div>
          ) : (
            <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-4 py-3 text-xs text-[#1A2B6D]">
              Vista de solo lectura del plan de materias. Solo el Rector puede crear, modificar, eliminar o importar materias institucionales.
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Materias registradas ({visibleSubjects.length})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Código</th>
                    <th className="px-3 py-3">Nombre</th>
                    <th className="px-3 py-3">Área</th>
                    <th className="px-3 py-3">Descripción</th>
                    <th className="px-3 py-3">Estado</th>
                    {isRector && <th className="px-5 py-3 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleSubjects.map((s) => (
                    <tr key={s.id} className={`hover:bg-slate-50 ${!s.active ? 'opacity-60' : ''}`}>
                      <td className="px-5 py-3 font-mono font-semibold text-[#1A2B6D]">{s.code}</td>
                      <td className="px-3 py-3 font-medium text-slate-900">{s.name}</td>
                      <td className="px-3 py-3 text-slate-600">{s.area}</td>
                      <td className="px-3 py-3 text-slate-500 max-w-xs truncate">{s.description || '—'}</td>
                      <td className="px-3 py-3">
                        <span className={`font-medium ${s.active ? 'text-emerald-700' : 'text-slate-500'}`}>
                          {s.active ? 'Activa' : 'Inactiva'}
                        </span>
                      </td>
                      {isRector && (
                        <td className="px-5 py-3 text-right whitespace-nowrap space-x-3">
                          <button onClick={() => openEditSubject(s)} className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline">
                            <Pencil className="h-3.5 w-3.5" /> Editar
                          </button>
                          {s.active ? (
                            <button
                              onClick={() => setConfirmDelete({ type: 'subject', id: s.id, label: `Materia ${s.name} (${s.code})` })}
                              className="inline-flex items-center gap-1 text-red-700 hover:underline"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Eliminar
                            </button>
                          ) : (
                            <button onClick={() => handleReactivateSubject(s)} className="inline-flex items-center gap-1 text-emerald-700 hover:underline">
                              <RotateCcw className="h-3.5 w-3.5" /> Reactivar
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB: ASIGNACIONES (RECTOR Y COORDINADOR) ================= */}
      {activeTab === 'assignments' && (
        <div className="space-y-6">
          {/* 1. Asignación académica: Docente -> Curso -> Materia */}
          <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Asignar docente a un curso y materia
              </h2>
              <p className="text-xs text-slate-500">
                El docente únicamente podrá ver y ajustar calificaciones en su Planilla SIEE para los cursos y áreas que tenga asignados aquí.
              </p>
            </div>
            <form onSubmit={handleCreateTeacherAssignment} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <select
                value={asgTeacherId || activeTeachers[0]?.id || 0}
                onChange={(e) => setAsgTeacherId(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {activeTeachers.length === 0 && <option value={0}>No hay docentes activos</option>}
                {activeTeachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.fullName} (Doc. {t.documentNumber})
                  </option>
                ))}
              </select>
              <select
                value={asgCourseId || scopedActiveCourses[0]?.id || 0}
                onChange={(e) => setAsgCourseId(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {scopedActiveCourses.length === 0 && <option value={0}>Sin cursos disponibles</option>}
                {scopedActiveCourses.map((c) => {
                  const cm = bootstrap.campuses.find((x) => x.id === c.campusId);
                  return (
                    <option key={c.id} value={c.id}>
                      Curso {c.code} · {cm?.name ?? 'Sede'} ({c.shift})
                    </option>
                  );
                })}
              </select>
              <select
                value={asgSubjectId || bootstrap.subjects.find((s) => s.active)?.id || 0}
                onChange={(e) => setAsgSubjectId(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              >
                {bootstrap.subjects.filter((s) => s.active).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.area})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={activeTeachers.length === 0 || scopedActiveCourses.length === 0}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Asignar materia
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <select
                value={asgFilterCourseId}
                onChange={(e) => setAsgFilterCourseId(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value={0}>Todos los cursos</option>
                {scopedActiveCourses.map((c) => (
                  <option key={c.id} value={c.id}>Curso {c.code} ({c.shift})</option>
                ))}
              </select>
              <select
                value={asgFilterTeacherId}
                onChange={(e) => setAsgFilterTeacherId(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value={0}>Todos los docentes</option>
                {activeTeachers.map((t) => (
                  <option key={t.id} value={t.id}>{t.fullName}</option>
                ))}
              </select>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Docente</th>
                    <th className="px-3 py-2.5">Curso</th>
                    <th className="px-3 py-2.5">Sede / Jornada</th>
                    <th className="px-3 py-2.5">Materia / Área</th>
                    <th className="px-4 py-2.5 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleAssignments.map((a) => {
                    const t = bootstrap.users.find((u) => u.id === a.teacherUserId);
                    const c = bootstrap.courses.find((x) => x.id === a.courseId);
                    const cm = c ? bootstrap.campuses.find((x) => x.id === c.campusId) : null;
                    const s = bootstrap.subjects.find((x) => x.id === a.subjectId);
                    return (
                      <tr key={a.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-medium text-slate-900">{t?.fullName ?? `Docente #${a.teacherUserId}`}</td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-[#1A2B6D]">{c?.code ?? '—'}</td>
                        <td className="px-3 py-2.5 text-slate-600">{cm?.name ?? '—'} · {c?.shift ?? '—'}</td>
                        <td className="px-3 py-2.5 text-slate-700">
                          {s?.name ?? 'Materia'} <span className="text-slate-400">({s?.area ?? '—'})</span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            onClick={() => handleRemoveTeacherAssignment(a.id)}
                            className="inline-flex items-center gap-1 text-red-700 hover:underline"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Retirar
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {visibleAssignments.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-500">
                        No hay asignaciones académicas registradas para el filtro actual.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2. Dirección de curso (opcional) */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-3.5">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Dirección de curso (opcional)
              </h2>
              <p className="text-xs text-slate-500">
                La dirección de curso permite consultar el estado académico consolidado del grupo y exportarlo a PDF, sin otorgar permisos para editar notas de áreas no asignadas.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Curso</th>
                    <th className="px-3 py-3">Sede</th>
                    <th className="px-3 py-3">Jornada</th>
                    <th className="px-5 py-3">Director de curso asignado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {scopedActiveCourses.map((c) => {
                    const cm = bootstrap.campuses.find((x) => x.id === c.campusId);
                    const currentDirector = activeTeachers.find((t) => t.assignedCourseId === c.id);
                    return (
                      <tr key={c.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3 font-medium text-slate-900">
                          <span className="font-mono font-semibold text-[#1A2B6D]">{c.code}</span> — {c.name}
                        </td>
                        <td className="px-3 py-3 text-slate-600">{cm?.name ?? '—'}</td>
                        <td className="px-3 py-3 text-slate-600">{c.shift}</td>
                        <td className="px-5 py-3">
                          <select
                            value={currentDirector?.id ?? 0}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              void handleSetCourseDirector(c.id, val > 0 ? val : null);
                            }}
                            className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          >
                            <option value={0}>Sin director de curso</option>
                            {activeTeachers.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.fullName}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 3. Multi-sede / jornada para coordinadores (SOLO RECTOR) */}
          {isRector && (
            <div className="rounded-lg border border-[#C6DCF2] bg-white p-5 space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-[#1A2B6D]">
                  Sedes y jornadas asignadas a coordinadores
                </h2>
                <p className="text-xs text-slate-500">
                  Puedes asignar una o más sedes a cada coordinador e incluso asignar diferentes coordinadores a la misma sede en distintas jornadas (Mañana, Tarde, Noche, Única o Todas).
                </p>
              </div>
              <form onSubmit={handleAddCoordinatorScope} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <select
                  value={coordAssignUserId || activeCoordinators[0]?.id || 0}
                  onChange={(e) => setCoordAssignUserId(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  {activeCoordinators.length === 0 && <option value={0}>No hay coordinadores activos</option>}
                  {activeCoordinators.map((co) => (
                    <option key={co.id} value={co.id}>{co.fullName}</option>
                  ))}
                </select>
                <select
                  value={coordAssignCampusId || bootstrap.campuses.find((cm) => cm.active)?.id || 0}
                  onChange={(e) => setCoordAssignCampusId(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  {bootstrap.campuses.filter((cm) => cm.active).map((cm) => (
                    <option key={cm.id} value={cm.id}>{cm.name}</option>
                  ))}
                </select>
                <select
                  value={coordAssignShift}
                  onChange={(e) => setCoordAssignShift(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  {SHIFT_OPTIONS.map((sh) => (
                    <option key={sh} value={sh}>Jornada {sh}</option>
                  ))}
                  <option value="Todas">Todas las jornadas</option>
                </select>
                <button
                  type="submit"
                  disabled={activeCoordinators.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1A2B6D] px-4 py-2 text-xs font-medium text-white hover:opacity-95 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Asignar sede y jornada
                </button>
              </form>

              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {activeCoordinators.map((co) => {
                  const scopes = (bootstrap.coordinatorAssignments ?? []).filter(
                    (ca) => ca.active && ca.coordinatorUserId === co.id
                  );
                  return (
                    <div key={co.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                      <div>
                        <div className="font-semibold text-slate-900">{co.fullName}</div>
                        <div className="font-mono text-[11px] text-slate-500">Doc. {co.documentNumber}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {scopes.length === 0 ? (
                          <span className="text-slate-400">Sin sedes asignadas</span>
                        ) : (
                          scopes.map((sc) => {
                            const cm = bootstrap.campuses.find((x) => x.id === sc.campusId);
                            return (
                              <span
                                key={sc.id}
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#C6DCF2] bg-[#EDF5FC] px-2.5 py-1 text-[11px] font-medium text-[#1A2B6D]"
                              >
                                {cm?.name ?? `Sede ${sc.campusId}`} · {sc.shift}
                                <button
                                  type="button"
                                  onClick={() => handleRemoveCoordinatorScope(sc.id)}
                                  className="rounded p-0.5 text-red-600 hover:bg-red-100"
                                  title="Retirar sede / jornada"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
                {activeCoordinators.length === 0 && (
                  <div className="px-4 py-6 text-center text-xs text-slate-500">
                    Registra un coordinador en la pestaña Usuarios para asignarle sedes y jornadas.
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= TAB: BASE DE DATOS (RECTOR ONLY) ================= */}
      {isRector && activeTab === 'database' && (
        <DatabaseMaintenancePanel onRefreshBootstrap={onRefreshBootstrap} />
      )}

      {/* ================= EDIT USER MODAL ================= */}
      {editUserTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Editar usuario: {editUserTarget.fullName}
              </h3>
              <button onClick={() => setEditUserTarget(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <form onSubmit={handleSaveUserEdit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Nombres</span>
                <input required value={editUserForm.firstName} onChange={(e) => setEditUserForm((p) => ({ ...p, firstName: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Apellidos</span>
                <input required value={editUserForm.lastName} onChange={(e) => setEditUserForm((p) => ({ ...p, lastName: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Documento</span>
                <input required value={editUserForm.documentNumber} onChange={(e) => setEditUserForm((p) => ({ ...p, documentNumber: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Correo electrónico</span>
                <input required type="email" value={editUserForm.email} onChange={(e) => setEditUserForm((p) => ({ ...p, email: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>

              {isRector && (
                <>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-slate-700">Cargo</span>
                    <select value={editUserForm.role} onChange={(e) => setEditUserForm((p) => ({ ...p, role: e.target.value as CanonicalRole }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                      <option value="ESTUDIANTE">Estudiante</option>
                      <option value="DOCENTE">Docente</option>
                      <option value="COORDINADOR">Coordinador</option>
                      <option value="RECTOR">Rector</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-slate-700">Sede</span>
                    <select value={editUserForm.campusId} onChange={(e) => setEditUserForm((p) => ({ ...p, campusId: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                      {bootstrap.campuses.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                </>
              )}

              {(isRector ? editUserForm.role : normalizeRole(editUserTarget.role)) !== 'COORDINADOR' && (
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Jornada</span>
                  <select
                    disabled={!isRector && normalizeRole(editUserTarget.role) === 'ESTUDIANTE'}
                    value={editUserForm.shift}
                    onChange={(e) => setEditUserForm((p) => ({ ...p, shift: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-50"
                  >
                    <option value="Mañana">Mañana</option>
                    <option value="Tarde">Tarde</option>
                    <option value="Noche">Noche</option>
                    <option value="Única">Única</option>
                  </select>
                </label>
              )}

              {(isRector ? editUserForm.role : normalizeRole(editUserTarget.role)) === 'ESTUDIANTE' && (
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Curso</span>
                  <select value={editUserForm.courseId} onChange={(e) => setEditUserForm((p) => ({ ...p, courseId: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                    <option value={0}>Sin asignar</option>
                    {allowedEditCourses.map((c) => (
                      <option key={c.id} value={c.id}>Curso {c.code} ({c.shift})</option>
                    ))}
                  </select>
                </label>
              )}

              {isRector && editUserForm.role === 'DOCENTE' && (
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-slate-700">Dirección de curso (opcional)</span>
                  <select value={editUserForm.assignedCourseId} onChange={(e) => setEditUserForm((p) => ({ ...p, assignedCourseId: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                    <option value={0}>Sin dirección de curso</option>
                    {bootstrap.courses
                      .filter((c) => c.active)
                      .map((c) => {
                        const cm = bootstrap.campuses.find((cp) => cp.id === c.campusId);
                        return (
                          <option key={c.id} value={c.id}>
                            Curso {c.code} — {c.name} ({cm?.name ?? 'Sede'})
                          </option>
                        );
                      })}
                  </select>
                </label>
              )}

              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditUserTarget(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancelar</button>
                <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">Guardar cambios</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= EDIT CAMPUS MODAL ================= */}
      {editCampusTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Editar sede: {editCampusTarget.name}
              </h3>
              <button onClick={() => setEditCampusTarget(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <form onSubmit={handleSaveCampusEdit} className="space-y-3">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-slate-700">Nombre de la sede</span>
                <input
                  required
                  minLength={2}
                  value={editCampusForm.name}
                  onChange={(e) => setEditCampusForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-slate-700">Dirección</span>
                <input
                  value={editCampusForm.address}
                  onChange={(e) => setEditCampusForm((p) => ({ ...p, address: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditCampusTarget(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancelar</button>
                <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">Guardar cambios</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= ASSIGN COURSES TO CAMPUS MODAL ================= */}
      {assignCampusTarget && (() => {
        const currentCourses = bootstrap.courses.filter((c) => c.active && c.campusId === assignCampusTarget.id);
        const otherCourses = bootstrap.courses.filter((c) => c.active && c.campusId !== assignCampusTarget.id);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
            <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Asignar cursos a: {assignCampusTarget.name}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Consulta los cursos actuales de esta sede o traslada cursos activos desde otra sede.
                  </p>
                </div>
                <button onClick={() => setAssignCampusTarget(null)}><X className="h-5 w-5 text-slate-500" /></button>
              </div>

              <div className="overflow-y-auto space-y-4 pr-1">
                <div className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] p-3 space-y-2">
                  <div className="text-xs font-semibold text-[#1A2B6D]">
                    Cursos actualmente asignados ({currentCourses.length})
                  </div>
                  {currentCourses.length === 0 ? (
                    <p className="text-xs text-slate-600">Esta sede aún no tiene cursos activos asignados.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {currentCourses.map((c) => {
                        const count = bootstrap.enrollments.filter((e) => e.courseId === c.id && e.status === 'ACTIVA' && e.active).length;
                        return (
                          <span key={c.id} className="rounded border border-[#C6DCF2] bg-white px-2 py-1 text-[11px] font-medium text-slate-700">
                            <strong className="font-mono text-[#0A5EB0]">{c.code}</strong> · {c.shift} · {count} est.
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>

                <form id="assign-courses-form" onSubmit={handleSaveAssignCourses} className="space-y-2">
                  <div className="text-xs font-semibold text-slate-800">
                    Selecciona cursos de otras sedes para trasladar a {assignCampusTarget.name}:
                  </div>
                  {otherCourses.length === 0 ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                      Todos los cursos activos ya están asignados a esta sede. Puedes crear un nuevo curso en la pestaña{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setNewCourse((p) => ({ ...p, campusId: assignCampusTarget.id }));
                          setAssignCampusTarget(null);
                          setActiveTab('courses');
                        }}
                        className="font-medium text-[#0A5EB0] underline"
                      >
                        Cursos
                      </button>.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                      {otherCourses.map((c) => {
                        const originCampus = bootstrap.campuses.find((cm) => cm.id === c.campusId);
                        const enrolledCount = bootstrap.enrollments.filter((e) => e.courseId === c.id && e.status === 'ACTIVA' && e.active).length;
                        const checked = assignCourseIds.includes(c.id);
                        return (
                          <label key={c.id} className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-xs hover:bg-slate-50 ${checked ? 'bg-[#EDF5FC]/60' : ''}`}>
                            <span className="flex items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleAssignCourse(c.id)}
                                className="rounded border-slate-300 text-[#0A5EB0]"
                              />
                              <span>
                                <strong className="font-mono text-[#1A2B6D]">{c.code}</strong> — {c.name}
                                <span className="ml-2 text-slate-500">({c.shift} · {enrolledCount} est.)</span>
                              </span>
                            </span>
                            <span className="shrink-0 text-[11px] text-slate-500">
                              Sede actual: {originCampus?.name ?? '—'}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </form>
              </div>

              <div className="flex items-center justify-between border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setNewCourse((p) => ({ ...p, campusId: assignCampusTarget.id }));
                    setAssignCampusTarget(null);
                    setActiveTab('courses');
                  }}
                  className="text-xs font-medium text-[#0A5EB0] hover:underline"
                >
                  + Crear curso nuevo en esta sede
                </button>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setAssignCampusTarget(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cerrar</button>
                  <button
                    type="submit"
                    form="assign-courses-form"
                    disabled={assignCourseIds.length === 0 || assignSaving}
                    className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F] disabled:opacity-50"
                  >
                    {assignSaving ? 'Asignando...' : `Asignar seleccionados (${assignCourseIds.length})`}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ================= EDIT COURSE MODAL ================= */}
      {editCourseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Editar curso: {editCourseTarget.code}
              </h3>
              <button onClick={() => setEditCourseTarget(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <form onSubmit={handleSaveCourseEdit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Sede</span>
                <select value={editCourseForm.campusId} onChange={(e) => setEditCourseForm((p) => ({ ...p, campusId: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                  {bootstrap.campuses.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Grado</span>
                <select value={editCourseForm.gradeId} onChange={(e) => setEditCourseForm((p) => ({ ...p, gradeId: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                  {bootstrap.grades.filter((g) => g.active).map((g) => <option key={g.id} value={g.id}>Grado {g.code}° ({g.name})</option>)}
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Código</span>
                <input required value={editCourseForm.code} onChange={(e) => setEditCourseForm((p) => ({ ...p, code: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Nombre</span>
                <input required value={editCourseForm.name} onChange={(e) => setEditCourseForm((p) => ({ ...p, name: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Jornada</span>
                <select value={editCourseForm.shift} onChange={(e) => setEditCourseForm((p) => ({ ...p, shift: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2">
                  <option value="Mañana">Mañana</option>
                  <option value="Tarde">Tarde</option>
                  <option value="Noche">Noche</option>
                  <option value="Única">Única</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Año académico</span>
                <input required type="number" min={2000} max={2100} value={editCourseForm.academicYear} onChange={(e) => setEditCourseForm((p) => ({ ...p, academicYear: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Capacidad máxima</span>
                <input required type="number" min={1} max={100} value={editCourseForm.capacity} onChange={(e) => setEditCourseForm((p) => ({ ...p, capacity: Number(e.target.value) }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditCourseTarget(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancelar</button>
                <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">Guardar cambios</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= EDIT SUBJECT MODAL ================= */}
      {editSubjectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Editar materia: {editSubjectTarget.name}
              </h3>
              <button onClick={() => setEditSubjectTarget(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <form onSubmit={handleSaveSubjectEdit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Código</span>
                <input required value={editSubjectForm.code} onChange={(e) => setEditSubjectForm((p) => ({ ...p, code: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-700">Área</span>
                <input required value={editSubjectForm.area} onChange={(e) => setEditSubjectForm((p) => ({ ...p, area: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-slate-700">Nombre de la materia</span>
                <input required value={editSubjectForm.name} onChange={(e) => setEditSubjectForm((p) => ({ ...p, name: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="font-medium text-slate-700">Descripción</span>
                <textarea rows={3} value={editSubjectForm.description} onChange={(e) => setEditSubjectForm((p) => ({ ...p, description: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </label>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditSubjectTarget(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancelar</button>
                <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">Guardar cambios</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================= PASSWORD RESET MODAL ================= */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Gestionar clave: {resetTarget.fullName}
              </h3>
              <button onClick={() => setResetTarget(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <p className="text-xs text-slate-500">
              Documento: <span className="font-mono font-semibold text-slate-800">{resetTarget.documentNumber}</span>
            </p>

            <form onSubmit={handleDirectReset} className="space-y-2.5 border-b border-slate-200 pb-4">
              <div className="text-xs font-semibold text-slate-700">Asignar nueva contraseña temporal</div>
              <input
                required
                type="password"
                minLength={6}
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                placeholder="Nueva contraseña (mín. 6 caracteres)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">
                Restablecer clave
              </button>
            </form>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700">O emitir código temporal de un solo uso</div>
              <button onClick={handleIssueRecoveryCode} className="rounded-lg border border-[#C6DCF2] bg-[#EDF5FC] px-4 py-2 text-xs font-medium text-[#0A5EB0]">
                Generar código de recuperación (30 min)
              </button>
              {issuedCode && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  Entrega este código de un solo uso al usuario: <strong className="font-mono text-sm">{issuedCode.code}</strong>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= DELETE CONFIRMATION MODAL ================= */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-base font-semibold text-slate-900">Confirmar eliminación</h3>
            <p className="text-xs text-slate-600">
              ¿Deseas desactivar (eliminación lógica) <strong className="text-slate-900">{confirmDelete.label}</strong>? El historial académico se conservará y podrás reactivarlo desde la vista de inactivos.
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmDelete(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancelar</button>
              <button onClick={handleConfirmDelete} className="rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800">Sí, eliminar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
