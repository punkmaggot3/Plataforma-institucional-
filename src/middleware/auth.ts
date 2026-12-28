import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { coordinatorAssignments, userSessions, users } from '../db/schema.ts';
import { normalizeRole, type CanonicalRole, type UserRole } from '../shared/grading.ts';
import { hashToken } from '../server/password.ts';

export const INITIAL_ADMIN_EMAIL = 'die.go.03.nie.to@gmail.com';

export interface DbUser {
  id: number;
  uid: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  documentNumber: string;
  role: CanonicalRole;
  specialty: string;
  campusId: number | null;
  shift: string;
  assignedCourseId: number | null;
  assignedGradeId: number | null;
  coordinatorScopes?: Array<{ id: number; campusId: number; shift: string }>;
  mustChangePassword: boolean;
  active: boolean;
}

export interface AuthRequest extends Request {
  decodedToken?: DecodedIdToken;
  sessionTokenHash?: string;
  appUser?: DbUser;
}

export function mapDbUser(row: typeof users.$inferSelect): DbUser {
  const fullName = row.fullName || `${row.firstName} ${row.lastName}`.trim();
  const parts = fullName.split(/\s+/).filter(Boolean);
  const firstName = row.firstName || parts[0] || '';
  const lastName = row.lastName || parts.slice(1).join(' ') || '';
  return {
    id: row.id,
    uid: row.uid,
    email: row.email,
    firstName,
    lastName,
    fullName,
    documentNumber: row.documentNumber,
    role: normalizeRole(row.role),
    specialty: row.specialty,
    campusId: row.campusId ?? null,
    shift: row.shift || 'Mañana',
    assignedCourseId: row.assignedCourseId ?? null,
    assignedGradeId: row.assignedGradeId ?? null,
    mustChangePassword: Boolean(row.mustChangePassword),
    active: row.active,
  };
}

export async function loadCoordinatorScopes(
  userId: number
): Promise<Array<{ id: number; campusId: number; shift: string }>> {
  return db
    .select({
      id: coordinatorAssignments.id,
      campusId: coordinatorAssignments.campusId,
      shift: coordinatorAssignments.shift,
    })
    .from(coordinatorAssignments)
    .where(and(eq(coordinatorAssignments.coordinatorUserId, userId), eq(coordinatorAssignments.active, true)));
}

export function getCoordinatorEffectiveScopes(
  user: DbUser
): Array<{ campusId: number; shift: string }> {
  if (user.coordinatorScopes && user.coordinatorScopes.length > 0) {
    return user.coordinatorScopes.map((s) => ({ campusId: s.campusId, shift: s.shift }));
  }
  if (user.campusId) {
    return [{ campusId: user.campusId, shift: user.shift || 'Todas' }];
  }
  return [];
}

export function canCoordinatorAccessCampusShift(
  user: DbUser,
  campusId: number | null | undefined,
  shift: string | null | undefined
): boolean {
  if (isRector(user)) return true;
  if (normalizeRole(user.role) !== 'COORDINADOR' || !campusId) return false;
  const scopes = getCoordinatorEffectiveScopes(user);
  return scopes.some((sc) => {
    if (sc.campusId !== campusId) return false;
    const scShift = sc.shift.trim().toLowerCase();
    if (!scShift || scShift === 'todas' || scShift === 'todos') return true;
    if (!shift) return true;
    return scShift === shift.trim().toLowerCase();
  });
}

export async function syncUserByToken(decoded: DecodedIdToken): Promise<DbUser> {
  const email = (decoded.email ?? '').toLowerCase().trim();
  const displayName = decoded.name ?? (email ? email.split('@')[0] : 'Usuario');
  const nameParts = displayName.split(/\s+/).filter(Boolean);
  const isInitialAdmin = email === INITIAL_ADMIN_EMAIL;

  if (email) {
    const existingByEmail = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (existingByEmail.length > 0) {
      const target = existingByEmail[0];
      const nextRole: CanonicalRole = isInitialAdmin ? 'RECTOR' : normalizeRole(target.role);
      const updated = await db
        .update(users)
        .set({
          uid: decoded.uid,
          role: nextRole,
          fullName: target.fullName || displayName,
          firstName: target.firstName || nameParts[0] || '',
          lastName: target.lastName || nameParts.slice(1).join(' ') || '',
          updatedAt: new Date(),
          updatedBy: 'auth-sync',
        })
        .where(eq(users.id, target.id))
        .returning();
      return mapDbUser(updated[0]);
    }
  }

  const inserted = await db
    .insert(users)
    .values({
      uid: decoded.uid,
      email: email || `${decoded.uid}@placeholder.local`,
      firstName: nameParts[0] || '',
      lastName: nameParts.slice(1).join(' ') || '',
      fullName: displayName,
      role: isInitialAdmin ? 'RECTOR' : 'ESTUDIANTE',
      updatedBy: 'auth-sync',
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: {
        email: email || `${decoded.uid}@placeholder.local`,
        role: isInitialAdmin ? 'RECTOR' : undefined,
        updatedAt: new Date(),
      },
    })
    .returning();

  return mapDbUser(inserted[0]);
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'No autorizado: falta token de sesión.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'No autorizado: token vacío.' });
    return;
  }

  // 1. First check opaque document+password session tokens stored hashed in PostgreSQL.
  try {
    const tokenHash = hashToken(token);
    const now = new Date();
    const sessionRows = await db
      .select({ session: userSessions, user: users })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .where(
        and(
          eq(userSessions.tokenHash, tokenHash),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now)
        )
      )
      .limit(1);

    if (sessionRows.length > 0) {
      const appUser = mapDbUser(sessionRows[0].user);
      if (!appUser.active) {
        res.status(403).json({ error: 'Esta cuenta se encuentra desactivada en la institución.' });
        return;
      }
      if (appUser.role === 'COORDINADOR') {
        appUser.coordinatorScopes = await loadCoordinatorScopes(appUser.id);
      }
      req.sessionTokenHash = tokenHash;
      req.appUser = appUser;
      next();
      return;
    }
  } catch (err) {
    console.error('Session lookup error:', err);
  }

  // 2. Fallback to Firebase ID Token (Google Sign-In for Rector/linked accounts).
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.decodedToken = decoded;
    req.appUser = await syncUserByToken(decoded);
    if (!req.appUser.active) {
      res.status(403).json({ error: 'Esta cuenta se encuentra desactivada en la institución.' });
      return;
    }
    if (req.appUser.role === 'COORDINADOR') {
      req.appUser.coordinatorScopes = await loadCoordinatorScopes(req.appUser.id);
    }
    next();
  } catch (error) {
    console.error('Auth verification error:', error);
    res.status(401).json({ error: 'Sesión inválida o expirada. Inicia sesión nuevamente.' });
  }
};

export function hasRole(role: UserRole, allowed: UserRole[]): boolean {
  const canonical = normalizeRole(role);
  return allowed.some((a) => normalizeRole(a) === canonical);
}

export const requireRoles =
  (...allowed: UserRole[]) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.appUser) {
      res.status(401).json({ error: 'No autenticado.' });
      return;
    }
    if (!hasRole(req.appUser.role, allowed)) {
      res.status(403).json({
        error: `Acceso denegado. Se requiere cargo: ${allowed.map((r) => normalizeRole(r)).join(' o ')}.`,
      });
      return;
    }
    next();
  };

export function isRector(user: DbUser): boolean {
  return normalizeRole(user.role) === 'RECTOR';
}

export function isCoordinatorOrRector(user: DbUser): boolean {
  const r = normalizeRole(user.role);
  return r === 'RECTOR' || r === 'COORDINADOR';
}

export function canAccessCampus(user: DbUser, campusId: number | null | undefined): boolean {
  if (isRector(user)) return true;
  if (!campusId) return false;
  if (normalizeRole(user.role) === 'COORDINADOR') {
    return getCoordinatorEffectiveScopes(user).some((sc) => sc.campusId === campusId);
  }
  return Boolean(user.campusId && user.campusId === campusId);
}

export function canAccessGrade(user: DbUser, gradeId: number | null | undefined): boolean {
  if (isRector(user) || normalizeRole(user.role) === 'COORDINADOR') return true;
  if (normalizeRole(user.role) === 'DOCENTE') {
    return Boolean(gradeId && user.assignedGradeId && user.assignedGradeId === gradeId);
  }
  return false;
}

export function canAccessCourse(
  user: DbUser,
  course: { id: number; campusId: number; gradeId: number; shift?: string },
  studentEnrolledCourseId?: number | null
): boolean {
  const role = normalizeRole(user.role);
  if (role === 'RECTOR') return true;
  if (role === 'COORDINADOR') {
    return canCoordinatorAccessCampusShift(user, course.campusId, course.shift);
  }
  if (role === 'DOCENTE') {
    return Boolean(user.assignedCourseId && course.id === user.assignedCourseId);
  }
  return Boolean(studentEnrolledCourseId && studentEnrolledCourseId === course.id);
}

export function canManageUserRecord(
  actor: DbUser,
  target: { role: string; campusId: number | null; shift?: string }
): boolean {
  const actorRole = normalizeRole(actor.role);
  const targetRole = normalizeRole(target.role);
  if (actorRole === 'RECTOR') return true;
  if (actorRole === 'COORDINADOR') {
    if (targetRole !== 'ESTUDIANTE') return false;
    return canCoordinatorAccessCampusShift(actor, target.campusId, target.shift);
  }
  return false;
}

export const COORDINATOR_MAX_COMPARISON_COURSES = 3;
