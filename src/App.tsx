import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  ArrowRightLeft,
  BarChart3,
  Bell,
  BookMarked,
  BookOpen,
  ClipboardCheck,
  ClipboardList,
  FileText,
  GraduationCap,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Radio,
  Settings,
  ShieldCheck,
  UserCog,
  X,
} from 'lucide-react';
import {
  auth,
  authFetch,
  getSessionToken,
  logOut,
  setSessionToken,
  signInWithGoogle,
} from './lib/firebase.ts';
import { normalizeRole, type CanonicalRole } from './shared/grading.ts';
import type { AcademicBootstrap, AppUser } from './types.ts';
import { DashboardView } from './components/DashboardView.tsx';
import { ReportsStatsView } from './components/ReportsStatsView.tsx';
import { GradebookView } from './components/GradebookView.tsx';
import { ConvivenciaView } from './components/ConvivenciaView.tsx';
import { QuestionBankView } from './components/QuestionBankView.tsx';
import { LiveQuizView } from './components/LiveQuizView.tsx';
import { TransfersCsvView } from './components/TransfersCsvView.tsx';
import { AdminAcademicView } from './components/AdminAcademicView.tsx';
import { StudentPortalView } from './components/StudentPortalView.tsx';
import { CourseDirectionView } from './components/CourseDirectionView.tsx';
import { AuditLogView } from './components/AuditLogView.tsx';
import { NotificationsView } from './components/NotificationsView.tsx';
import { ImprovementPlansView } from './components/ImprovementPlansView.tsx';
import { SpecView } from './components/SpecView.tsx';

type TabKey =
  | 'dashboard'
  | 'reports'
  | 'gradebook'
  | 'course-direction'
  | 'improvement'
  | 'convivencia'
  | 'questions'
  | 'quiz'
  | 'transfers'
  | 'admin'
  | 'student'
  | 'notifications'
  | 'audit'
  | 'spec';

type AuthScreenMode = 'login' | 'recovery' | 'setup-rector';

const CAMPUS_IMG = '/src/assets/images/campus_gabriela_mistral_1798303791162.jpg';
const INSIGNIA_IMG = '/assets/aistudio/Logo_IE_010510b1.jpg';

const ROLE_LABELS: Record<CanonicalRole, string> = {
  RECTOR: 'Rector',
  COORDINADOR: 'Coordinador',
  DOCENTE: 'Docente',
  ESTUDIANTE: 'Estudiante',
};

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [hasDocSession, setHasDocSession] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [needsRectorSetup, setNeedsRectorSetup] = useState(false);
  const [authMode, setAuthMode] = useState<AuthScreenMode>('login');

  // Document+password login form
  const [loginDoc, setLoginDoc] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginRole, setLoginRole] = useState<CanonicalRole>('ESTUDIANTE');
  const [submittingAuth, setSubmittingAuth] = useState(false);

  // Recovery form
  const [recStep, setRecStep] = useState<'request' | 'reset'>('request');
  const [recDoc, setRecDoc] = useState('');
  const [recEmail, setRecEmail] = useState('');
  const [recCode, setRecCode] = useState('');
  const [recNewPass, setRecNewPass] = useState('');
  const [authInfo, setAuthInfo] = useState('');

  // First-time Rector setup form
  const [setupDoc, setSetupDoc] = useState('');
  const [setupFirst, setSetupFirst] = useState('');
  const [setupLast, setSetupLast] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPass, setSetupPass] = useState('');

  // App state
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [bootstrap, setBootstrap] = useState<AcademicBootstrap | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [selectedPeriodId, setSelectedPeriodId] = useState<number>(0);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<number>(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [authError, setAuthError] = useState('');
  const [unreadNotifications, setUnreadNotifications] = useState(0);

  // Profile / Change password modal
  const [profileOpen, setProfileOpen] = useState(false);
  const [profFirst, setProfFirst] = useState('');
  const [profLast, setProfLast] = useState('');
  const [profEmail, setProfEmail] = useState('');
  const [currPass, setCurrPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [profMsg, setProfMsg] = useState('');
  const [profErr, setProfErr] = useState('');

  useEffect(() => {
    fetch('/api/auth/setup-status')
      .then((r) => r.json())
      .then((j) => setNeedsRectorSetup(Boolean(j.needsRectorSetup)))
      .catch(() => {});

    return onAuthStateChanged(auth, (u) => {
      setFbUser(u);
      setAuthReady(true);
      if (!u && !getSessionToken()) {
        setAppUser(null);
        setBootstrap(null);
      }
    });
  }, []);

  const isAuthenticated = hasDocSession || Boolean(fbUser);

  const loadAppContext = useCallback(async () => {
    if (!hasDocSession && !auth.currentUser) return;
    setLoadingData(true);
    setAuthError('');
    try {
      const meRes = await authFetch('/api/me');
      if (!meRes.ok) {
        const msg = (await meRes.json()).error || 'No fue posible validar la sesión.';
        if (meRes.status === 401) {
          setSessionToken(null);
          setHasDocSession(false);
        }
        throw new Error(msg);
      }
      const meData: { user: AppUser } = await meRes.json();
      setAppUser(meData.user);
      setProfFirst(meData.user.firstName || '');
      setProfLast(meData.user.lastName || '');
      setProfEmail(meData.user.email || '');

      const bootRes = await authFetch('/api/academic/bootstrap');
      if (!bootRes.ok) {
        throw new Error((await bootRes.json()).error || 'Error cargando estructura institucional.');
      }
      const bootData: AcademicBootstrap = await bootRes.json();
      setBootstrap(bootData);

      setSelectedPeriodId((prev) => prev || bootData.periods[0]?.id || 0);
      const role = normalizeRole(meData.user.role);
      setSelectedAssignmentId((prev) => {
        const ownActive = bootData.teacherAssignments.filter(
          (a) => a.active && (role !== 'DOCENTE' || a.teacherUserId === meData.user.id)
        );
        if (prev && ownActive.some((a) => a.id === prev)) return prev;
        return ownActive[0]?.id ?? 0;
      });

      // Load unread notification counter (best-effort)
      authFetch('/api/notifications')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j && typeof j.unreadCount === 'number') setUnreadNotifications(j.unreadCount);
        })
        .catch(() => {});

      setActiveTab((prev) => {
        if (role === 'ESTUDIANTE') {
          return ['student', 'improvement', 'questions', 'quiz', 'reports', 'audit', 'spec'].includes(prev) ? prev : 'student';
        }
        if (role === 'COORDINADOR') {
          return ['dashboard', 'reports', 'course-direction', 'improvement', 'questions', 'transfers', 'admin', 'notifications', 'audit', 'spec'].includes(prev)
            ? prev
            : 'dashboard';
        }
        return prev;
      });
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : 'Error de conexión.');
    } finally {
      setLoadingData(false);
    }
  }, [hasDocSession]);

  useEffect(() => {
    if (isAuthenticated) {
      void loadAppContext();
    }
  }, [isAuthenticated, loadAppContext]);

  const handleDocumentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthInfo('');
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentNumber: loginDoc.trim(),
          password: loginPass,
          role: loginRole,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Credenciales inválidas.');
      setSessionToken(json.token);
      setHasDocSession(true);
      setLoginPass('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error al iniciar sesión.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleSetupRector = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthInfo('');
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/auth/setup-rector', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentNumber: setupDoc.trim(),
          firstName: setupFirst.trim(),
          lastName: setupLast.trim(),
          email: setupEmail.trim() || undefined,
          password: setupPass,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo configurar Rectoría.');
      setNeedsRectorSetup(false);
      setSessionToken(json.token);
      setHasDocSession(true);
      setAuthMode('login');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error configurando acceso.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleRequestRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthInfo('');
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/auth/request-recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentNumber: recDoc.trim(), email: recEmail.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo procesar la solicitud.');
      setAuthInfo(json.message);
      setRecStep('reset');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error en recuperación.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleCompleteRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthInfo('');
    setSubmittingAuth(true);
    try {
      const res = await fetch('/api/auth/reset-with-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentNumber: recDoc.trim(),
          code: recCode.trim(),
          newPassword: recNewPass,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Código inválido o expirado.');
      setAuthInfo(json.message);
      setAuthMode('login');
      setRecCode('');
      setRecNewPass('');
      setRecStep('request');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error restableciendo clave.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleGoogleLogin = async () => {
    setAuthError('');
    try {
      await signInWithGoogle();
    } catch {
      setAuthError('No fue posible completar el inicio de sesión con Google.');
    }
  };

  const handleFullLogout = async () => {
    try {
      if (getSessionToken()) {
        await authFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // ignore logout transport error
    }
    setSessionToken(null);
    setHasDocSession(false);
    setAppUser(null);
    setBootstrap(null);
    if (fbUser) await logOut();
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfMsg('');
    setProfErr('');
    try {
      const res = await authFetch('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          firstName: profFirst.trim(),
          lastName: profLast.trim(),
          email: profEmail.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudieron actualizar tus datos.');
      setAppUser(json.user);
      setProfMsg('Datos personales actualizados.');
    } catch (err) {
      setProfErr(err instanceof Error ? err.message : 'Error guardando datos.');
    }
  };

  const handleChangeOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfMsg('');
    setProfErr('');
    try {
      const res = await authFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: currPass || 'GOOGLE_INIT',
          newPassword: newPass,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo cambiar la contraseña.');
      setCurrPass('');
      setNewPass('');
      setProfMsg('Contraseña actualizada correctamente.');
    } catch (err) {
      setProfErr(err instanceof Error ? err.message : 'Error cambiando clave.');
    }
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F4F7FA] text-sm text-slate-500">
        Cargando plataforma...
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="grid min-h-screen grid-cols-1 bg-[#F4F7FA] lg:grid-cols-12">
        <div className="relative hidden overflow-hidden lg:col-span-7 lg:block">
          <img
            src={CAMPUS_IMG}
            alt="Institución Educativa Técnica Gabriela Mistral"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#08244D]/92 via-[#0A3A75]/55 to-[#0A3A75]/20" />
          <div className="absolute inset-x-0 bottom-0 p-12 text-white">
            <p className="text-xs font-medium text-[#F5C400]">
              Por una educación de calidad · Melgar, Tolima · DANE 173449000031
            </p>
            <h1 className="mt-2 max-w-xl font-display text-4xl font-semibold leading-tight tracking-tight text-balance">
              Institución Educativa Técnica Gabriela Mistral
            </h1>
            <p className="mt-3 max-w-lg text-sm leading-relaxed text-slate-200">
              Banco de preguntas DBA, pruebas diagnósticas aleatorias equilibradas por área, análisis estadístico comparativo, promedios externos y gestión académica SIEE con control estricto por cargo.
            </p>
          </div>
        </div>

        <div className="flex flex-col justify-between p-8 sm:p-10 lg:col-span-5">
          <div className="flex items-center gap-3">
            <img
              src={INSIGNIA_IMG}
              alt="Escudo Institución Educativa Técnica Gabriela Mistral Melgar Tolima"
              referrerPolicy="no-referrer"
              className="h-14 w-14 rounded-lg bg-white object-contain"
            />
            <div>
              <div className="font-display text-base font-semibold leading-tight text-[#0A5EB0]">
                I.E.T. Gabriela Mistral
              </div>
              <div className="text-xs text-slate-500">Por una educación de calidad</div>
            </div>
          </div>

          <div className="mx-auto w-full max-w-sm space-y-5">
            {authError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                {authError}
              </div>
            )}
            {authInfo && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                {authInfo}
              </div>
            )}

            {authMode === 'login' && (
              <>
                <div>
                  <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900">
                    Ingreso institucional
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Inicia sesión con tu documento, clave y cargo asignado.
                  </p>
                </div>

                <form onSubmit={handleDocumentLogin} className="space-y-3.5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Cargo</label>
                    <select
                      value={loginRole}
                      onChange={(e) => setLoginRole(e.target.value as CanonicalRole)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
                    >
                      <option value="ESTUDIANTE">Estudiante</option>
                      <option value="DOCENTE">Docente</option>
                      <option value="COORDINADOR">Coordinador</option>
                      <option value="RECTOR">Rector</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Número de documento</label>
                    <input
                      required
                      type="text"
                      value={loginDoc}
                      onChange={(e) => setLoginDoc(e.target.value)}
                      placeholder="Ej. 1057610101"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Contraseña</label>
                    <input
                      required
                      type="password"
                      value={loginPass}
                      onChange={(e) => setLoginPass(e.target.value)}
                      placeholder="••••••••"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-[#0A5EB0] focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submittingAuth}
                    className="w-full rounded-lg bg-[#0A5EB0] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#084C8F] disabled:opacity-60"
                  >
                    {submittingAuth ? 'Verificando...' : 'Ingresar a la plataforma'}
                  </button>
                </form>

                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError('');
                      setAuthInfo('');
                      setAuthMode('recovery');
                      setRecStep('request');
                    }}
                    className="font-medium text-[#0A5EB0] hover:underline"
                  >
                    ¿Olvidaste tu contraseña?
                  </button>
                  {needsRectorSetup && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuthError('');
                        setAuthMode('setup-rector');
                      }}
                      className="font-medium text-[#1A2B6D] hover:underline"
                    >
                      Configurar Rectoría
                    </button>
                  )}
                </div>

                <div className="relative border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    onClick={handleGoogleLogin}
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Acceder con cuenta Google institucional
                  </button>
                </div>
              </>
            )}

            {authMode === 'recovery' && (
              <>
                <div>
                  <h2 className="font-display text-xl font-semibold text-slate-900">
                    Recuperar contraseña
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    {recStep === 'request'
                      ? 'Registra tu documento y correo para solicitar un código temporal.'
                      : 'Ingresa el código de un solo uso entregado por Coordinación o Rectoría.'}
                  </p>
                </div>

                {recStep === 'request' ? (
                  <form onSubmit={handleRequestRecovery} className="space-y-3">
                    <input
                      required
                      value={recDoc}
                      onChange={(e) => setRecDoc(e.target.value)}
                      placeholder="Número de documento"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                    />
                    <input
                      required
                      type="email"
                      value={recEmail}
                      onChange={(e) => setRecEmail(e.target.value)}
                      placeholder="Correo registrado"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={submittingAuth}
                      className="w-full rounded-lg bg-[#0A5EB0] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#084C8F]"
                    >
                      Solicitar recuperación
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecStep('reset')}
                      className="w-full text-xs font-medium text-[#0A5EB0] hover:underline"
                    >
                      Ya tengo un código temporal
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleCompleteRecovery} className="space-y-3">
                    <input
                      required
                      value={recDoc}
                      onChange={(e) => setRecDoc(e.target.value)}
                      placeholder="Número de documento"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                    />
                    <input
                      required
                      value={recCode}
                      onChange={(e) => setRecCode(e.target.value)}
                      placeholder="Código temporal (ej. A1B2C3D4)"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm uppercase focus:border-[#0A5EB0] focus:outline-none"
                    />
                    <input
                      required
                      type="password"
                      minLength={6}
                      value={recNewPass}
                      onChange={(e) => setRecNewPass(e.target.value)}
                      placeholder="Nueva contraseña (mín. 6 caracteres)"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#0A5EB0] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={submittingAuth}
                      className="w-full rounded-lg bg-[#0A5EB0] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#084C8F]"
                    >
                      Restablecer contraseña
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setAuthError('');
                    setAuthInfo('');
                    setAuthMode('login');
                  }}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  ← Volver al inicio de sesión
                </button>
              </>
            )}

            {authMode === 'setup-rector' && (
              <>
                <div>
                  <h2 className="font-display text-xl font-semibold text-slate-900">
                    Activación inicial de Rectoría
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Esta configuración se ejecuta una sola vez y queda bloqueada automáticamente al guardar.
                  </p>
                </div>

                <form onSubmit={handleSetupRector} className="space-y-3">
                  <input required value={setupDoc} onChange={(e) => setSetupDoc(e.target.value)} placeholder="Documento del Rector" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                  <div className="grid grid-cols-2 gap-2">
                    <input required value={setupFirst} onChange={(e) => setSetupFirst(e.target.value)} placeholder="Nombres" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                    <input required value={setupLast} onChange={(e) => setSetupLast(e.target.value)} placeholder="Apellidos" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                  </div>
                  <input type="email" value={setupEmail} onChange={(e) => setSetupEmail(e.target.value)} placeholder="Correo institucional (opcional)" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                  <input required type="password" minLength={8} value={setupPass} onChange={(e) => setSetupPass(e.target.value)} placeholder="Contraseña segura (mín. 8 caracteres)" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                  <button type="submit" disabled={submittingAuth} className="w-full rounded-lg bg-[#1A2B6D] px-4 py-2.5 text-sm font-medium text-white hover:opacity-95">
                    Activar credenciales de Rectoría
                  </button>
                </form>

                <button
                  type="button"
                  onClick={() => setAuthMode('login')}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  ← Volver al inicio de sesión
                </button>
              </>
            )}
          </div>

          <div className="text-xs text-slate-400">
            Sistema Institucional de Evaluación · Melgar, Tolima · 2026
          </div>
        </div>
      </div>
    );
  }

  if (loadingData || !appUser || !bootstrap) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F4F7FA] p-6 text-sm text-slate-600">
        {authError ? (
          <div className="max-w-md space-y-3 rounded-lg border border-red-200 bg-white p-6 text-center">
            <div className="font-medium text-red-800">{authError}</div>
            <button onClick={loadAppContext} className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">
              Reintentar
            </button>
          </div>
        ) : (
          <span>Cargando estructura académica e indicadores...</span>
        )}
      </div>
    );
  }

  const role = normalizeRole(appUser.role);
  const navItems: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard; roles: CanonicalRole[] }> = [
    { key: 'dashboard', label: 'Panel', icon: LayoutDashboard, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE'] },
    { key: 'reports', label: 'Informes y estadísticas', icon: BarChart3, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE'] },
    { key: 'gradebook', label: 'Planilla SIEE', icon: ClipboardList, roles: ['RECTOR', 'DOCENTE'] },
    { key: 'course-direction', label: 'Dirección de curso', icon: ClipboardCheck, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE'] },
    { key: 'improvement', label: 'Planes de mejoramiento', icon: BookMarked, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE'] },
    { key: 'convivencia', label: 'Convivencia', icon: ShieldCheck, roles: ['RECTOR', 'DOCENTE'] },
    { key: 'questions', label: role === 'ESTUDIANTE' ? 'Mis pruebas DBA' : 'Banco y pruebas', icon: BookOpen, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE'] },
    { key: 'quiz', label: 'Quiz en vivo', icon: Radio, roles: ['RECTOR', 'DOCENTE', 'ESTUDIANTE'] },
    { key: 'transfers', label: 'CSV y traslados', icon: ArrowRightLeft, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE'] },
    { key: 'student', label: role === 'ESTUDIANTE' ? 'Mi portal' : 'Vista estudiante', icon: GraduationCap, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE'] },
    { key: 'admin', label: role === 'COORDINADOR' ? 'Gestión sede' : 'Gestión y usuarios', icon: Settings, roles: ['RECTOR', 'COORDINADOR'] },
    { key: 'notifications', label: 'Notificaciones', icon: Bell, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE'] },
    { key: 'audit', label: role === 'ESTUDIANTE' ? 'Mi historial' : 'Bitácora', icon: History, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE'] },
    { key: 'spec', label: 'Normativa y fórmulas', icon: FileText, roles: ['RECTOR', 'COORDINADOR', 'DOCENTE', 'ESTUDIANTE'] },
  ];

  const allowedNav = navItems.filter((item) => item.roles.includes(role));

  return (
    <div className="flex min-h-screen bg-[#F4F7FA] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex items-center gap-3 border-b border-slate-200 border-t-4 border-t-[#0A5EB0] px-4 py-3.5">
          <img
            src={INSIGNIA_IMG}
            alt="Escudo I.E.T. Gabriela Mistral"
            referrerPolicy="no-referrer"
            className="h-11 w-11 shrink-0 object-contain"
          />
          <div className="min-w-0">
            <div className="truncate font-display text-sm font-semibold text-[#1A2B6D]">
              Gabriela Mistral
            </div>
            <div className="truncate text-[11px] text-slate-500">Melgar, Tolima</div>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 p-3">
          {allowedNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => setActiveTab(item.key)}
                className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#EDF5FC] text-[#0A5EB0]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="flex-1 text-left">{item.label}</span>
                {item.key === 'notifications' && unreadNotifications > 0 && (
                  <span className="rounded-full bg-[#F5C400] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#1A2B6D]">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 space-y-2.5">
          <div>
            <div className="truncate text-xs font-semibold text-slate-900">{appUser.fullName}</div>
            <div className="truncate text-[11px] text-slate-500">
              {ROLE_LABELS[role]} · Doc. {appUser.documentNumber || '—'}
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs font-medium">
            <button
              onClick={() => {
                setProfMsg('');
                setProfErr('');
                setProfileOpen(true);
              }}
              className="inline-flex items-center gap-1 text-[#0A5EB0] hover:underline"
            >
              <UserCog className="h-3.5 w-3.5" /> Perfil y clave
            </button>
            <button
              onClick={handleFullLogout}
              className="inline-flex items-center gap-1 text-slate-600 hover:text-red-700"
            >
              <LogOut className="h-3.5 w-3.5" /> Salir
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 flex w-64 flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="font-display text-sm font-semibold">Gabriela Mistral</span>
              <button onClick={() => setMobileMenuOpen(false)}><X className="h-5 w-5" /></button>
            </div>
            <nav className="flex-1 space-y-0.5 p-3">
              {allowedNav.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    onClick={() => {
                      setActiveTab(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium ${
                      activeTab === item.key ? 'bg-[#EDF5FC] text-[#0A5EB0]' : 'text-slate-700'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-slate-200 p-4 flex items-center justify-between text-xs font-medium">
              <button onClick={() => { setMobileMenuOpen(false); setProfileOpen(true); }} className="inline-flex items-center gap-1 text-[#0A5EB0]">
                <KeyRound className="h-3.5 w-3.5" /> Perfil y clave
              </button>
              <button onClick={handleFullLogout} className="inline-flex items-center gap-1 text-slate-600">
                <LogOut className="h-3.5 w-3.5" /> Salir
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 border-t-2 border-t-[#F5C400] bg-white px-4 lg:px-8">
          <div className="flex items-center gap-3">
            <button onClick={() => setMobileMenuOpen(true)} className="rounded p-1.5 text-slate-600 lg:hidden">
              <Menu className="h-5 w-5" />
            </button>
            <span className="truncate text-sm font-medium text-slate-700">
              {allowedNav.find((n) => n.key === activeTab)?.label ?? 'Plataforma'}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {role !== 'ESTUDIANTE' && (
              <button
                type="button"
                onClick={() => setActiveTab('notifications')}
                title="Ver notificaciones y justificaciones"
                className="relative rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 hover:text-[#0A5EB0]"
              >
                <Bell className="h-4 w-4" />
                {unreadNotifications > 0 && (
                  <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#F5C400] px-1 font-mono text-[10px] font-bold text-[#1A2B6D]">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            )}
            <select
              value={selectedPeriodId}
              onChange={(e) => setSelectedPeriodId(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-[#0A5EB0] focus:outline-none"
            >
              {bootstrap.periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.academicYear}
                </option>
              ))}
            </select>
          </div>
        </header>

        {appUser.mustChangePassword && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900">
            <span>Por seguridad, te recomendamos cambiar tu contraseña temporal ahora.</span>
            <button
              onClick={() => setProfileOpen(true)}
              className="shrink-0 font-semibold text-[#0A5EB0] hover:underline"
            >
              Cambiar clave
            </button>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 p-5 lg:p-8">
          {activeTab === 'dashboard' && (
            <DashboardView
              bootstrap={bootstrap}
              selectedPeriodId={selectedPeriodId}
              onNavigate={(tab) => setActiveTab(tab as TabKey)}
            />
          )}
          {activeTab === 'reports' && (
            <ReportsStatsView bootstrap={bootstrap} user={appUser} />
          )}
          {activeTab === 'gradebook' && (
            <GradebookView
              bootstrap={bootstrap}
              user={appUser}
              selectedAssignmentId={selectedAssignmentId}
              selectedPeriodId={selectedPeriodId}
              onSelectAssignment={setSelectedAssignmentId}
              onRefreshBootstrap={loadAppContext}
              onNotificationsChanged={() => {
                void authFetch('/api/notifications')
                  .then((r) => (r.ok ? r.json() : null))
                  .then((j) => {
                    if (j && typeof j.unreadCount === 'number') setUnreadNotifications(j.unreadCount);
                  })
                  .catch(() => {});
              }}
            />
          )}
          {activeTab === 'course-direction' && (role === 'RECTOR' || role === 'COORDINADOR' || role === 'DOCENTE') && (
            <CourseDirectionView
              bootstrap={bootstrap}
              user={appUser}
              selectedPeriodId={selectedPeriodId}
              onNavigate={(tab) => setActiveTab(tab as TabKey)}
            />
          )}
          {activeTab === 'improvement' && (
            <ImprovementPlansView
              bootstrap={bootstrap}
              user={appUser}
              selectedPeriodId={selectedPeriodId}
              onNotificationsChanged={() => {
                void authFetch('/api/notifications')
                  .then((r) => (r.ok ? r.json() : null))
                  .then((j) => {
                    if (j && typeof j.unreadCount === 'number') setUnreadNotifications(j.unreadCount);
                  })
                  .catch(() => {});
              }}
            />
          )}
          {activeTab === 'convivencia' && (
            <ConvivenciaView
              bootstrap={bootstrap}
              user={appUser}
              selectedAssignmentId={selectedAssignmentId}
              selectedPeriodId={selectedPeriodId}
              onSelectAssignment={setSelectedAssignmentId}
              onRefreshBootstrap={loadAppContext}
            />
          )}
          {activeTab === 'questions' && (
            <QuestionBankView
              bootstrap={bootstrap}
              user={appUser}
              selectedPeriodId={selectedPeriodId}
            />
          )}
          {activeTab === 'quiz' && (
            <LiveQuizView
              bootstrap={bootstrap}
              user={appUser}
              selectedAssignmentId={selectedAssignmentId}
              selectedPeriodId={selectedPeriodId}
            />
          )}
          {activeTab === 'transfers' && (
            <TransfersCsvView
              bootstrap={bootstrap}
              user={appUser}
              onRefreshBootstrap={loadAppContext}
            />
          )}
          {activeTab === 'admin' && (role === 'RECTOR' || role === 'COORDINADOR') && (
            <AdminAcademicView
              bootstrap={bootstrap}
              user={appUser}
              onRefreshBootstrap={loadAppContext}
            />
          )}
          {activeTab === 'student' && (
            <StudentPortalView bootstrap={bootstrap} user={appUser} />
          )}
          {activeTab === 'notifications' && role !== 'ESTUDIANTE' && (
            <NotificationsView
              user={appUser}
              onUnreadCountChange={setUnreadNotifications}
              onOpenGradebook={(assignmentId, periodId) => {
                setSelectedAssignmentId(assignmentId);
                setSelectedPeriodId(periodId);
                setActiveTab('gradebook');
              }}
            />
          )}
          {activeTab === 'audit' && <AuditLogView user={appUser} />}
          {activeTab === 'spec' && <SpecView />}
        </main>
      </div>

      {/* Self-service Profile & Password Change Modal */}
      {profileOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-slate-900">Mi perfil y contraseña</h3>
              <button onClick={() => setProfileOpen(false)} className="text-slate-500 hover:text-slate-800">
                <X className="h-5 w-5" />
              </button>
            </div>

            {profMsg && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{profMsg}</div>}
            {profErr && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">{profErr}</div>}

            <form onSubmit={handleSaveProfile} className="space-y-3 border-b border-slate-200 pb-4">
              <div className="text-xs font-semibold text-slate-700">Datos personales</div>
              <div className="grid grid-cols-2 gap-2">
                <input required value={profFirst} onChange={(e) => setProfFirst(e.target.value)} placeholder="Nombres" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                <input required value={profLast} onChange={(e) => setProfLast(e.target.value)} placeholder="Apellidos" className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
              <input required type="email" value={profEmail} onChange={(e) => setProfEmail(e.target.value)} placeholder="Correo electrónico" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <button type="submit" className="rounded-lg bg-[#0A5EB0] px-4 py-2 text-xs font-medium text-white hover:bg-[#084C8F]">
                Guardar datos personales
              </button>
            </form>

            <form onSubmit={handleChangeOwnPassword} className="space-y-3">
              <div className="text-xs font-semibold text-slate-700">Cambiar contraseña</div>
              <input type="password" value={currPass} onChange={(e) => setCurrPass(e.target.value)} placeholder="Contraseña actual (opcional si ingresaste con Google)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <input required type="password" minLength={6} value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="Nueva contraseña (mín. 6 caracteres)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              <button type="submit" className="rounded-lg bg-[#1A2B6D] px-4 py-2 text-xs font-medium text-white hover:opacity-95">
                Actualizar contraseña
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
