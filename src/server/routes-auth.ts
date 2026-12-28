import { Router, type Response } from 'express';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { passwordResetTokens, userSessions, users } from '../db/schema.ts';
import {
  canManageUserRecord,
  isRector,
  mapDbUser,
  requireAuth,
  type AuthRequest,
} from '../middleware/auth.ts';
import { normalizeRole } from '../shared/grading.ts';
import {
  generateOpaqueToken,
  generateRecoveryCode,
  hashPassword,
  hashToken,
  verifyPassword,
} from './password.ts';
import { logAudit } from './gradebook.ts';

export const authRouter = Router();

function sendError(res: Response, status: number, message: string, err?: unknown) {
  if (err) console.error(`[AUTH ${status}] ${message}:`, err);
  res.status(status).json({ error: message });
}

const SESSION_DAYS = 7;

async function createSessionForUser(userId: number): Promise<{ token: string; expiresAt: Date }> {
  const token = generateOpaqueToken(32);
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(userSessions).values({
    userId,
    tokenHash,
    expiresAt,
  });
  return { token, expiresAt };
}

// Check if initial Rector password setup is still open (no Rector has a passwordHash yet).
authRouter.get('/auth/setup-status', async (_req, res) => {
  try {
    const rectors = await db
      .select({ id: users.id, passwordHash: users.passwordHash, role: users.role, active: users.active })
      .from(users)
      .where(eq(users.active, true));
    const rectorRows = rectors.filter((u) => normalizeRole(u.role) === 'RECTOR');
    const hasConfiguredRector = rectorRows.some((u) => Boolean(u.passwordHash));
    res.json({ needsRectorSetup: !hasConfiguredRector });
  } catch (err) {
    sendError(res, 500, 'No fue posible consultar el estado inicial de acceso.', err);
  }
});

// One-time Rector credential claim (locks itself immediately once claimed).
authRouter.post('/auth/setup-rector', async (req, res) => {
  const schema = z.object({
    documentNumber: z.string().trim().min(5, 'Documento inválido.'),
    firstName: z.string().trim().min(2),
    lastName: z.string().trim().min(2),
    email: z.string().trim().email().optional(),
    password: z.string().min(8, 'La clave debe tener al menos 8 caracteres.'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos inválidos.');
  }

  try {
    const allActive = await db
      .select({ id: users.id, role: users.role, passwordHash: users.passwordHash, email: users.email, documentNumber: users.documentNumber })
      .from(users)
      .where(eq(users.active, true));
    const rectorRows = allActive.filter((u) => normalizeRole(u.role) === 'RECTOR');
    if (rectorRows.some((u) => Boolean(u.passwordHash))) {
      return sendError(res, 403, 'La cuenta de Rectoría ya fue configurada. Inicia sesión con tu documento y clave.');
    }

    const passwordHash = hashPassword(parsed.data.password);
    const fullName = `${parsed.data.firstName} ${parsed.data.lastName}`.trim();

    let targetUser: typeof users.$inferSelect;
    if (rectorRows.length > 0) {
      const [updated] = await db
        .update(users)
        .set({
          documentNumber: parsed.data.documentNumber,
          firstName: parsed.data.firstName,
          lastName: parsed.data.lastName,
          fullName,
          email: parsed.data.email ? parsed.data.email.toLowerCase() : rectorRows[0].email,
          role: 'RECTOR',
          passwordHash,
          mustChangePassword: false,
          updatedAt: new Date(),
          updatedBy: 'rector-setup',
        })
        .where(eq(users.id, rectorRows[0].id))
        .returning();
      targetUser = updated;
    } else {
      const email = (parsed.data.email || `rector.${parsed.data.documentNumber}@gabrielamistral.edu.co`).toLowerCase();
      const [created] = await db
        .insert(users)
        .values({
          uid: `rector-${parsed.data.documentNumber}-${Date.now()}`,
          email,
          firstName: parsed.data.firstName,
          lastName: parsed.data.lastName,
          fullName,
          documentNumber: parsed.data.documentNumber,
          role: 'RECTOR',
          specialty: 'Rectoría Institucional',
          passwordHash,
          mustChangePassword: false,
          updatedBy: 'rector-setup',
        })
        .returning();
      targetUser = created;
    }

    const session = await createSessionForUser(targetUser.id);
    await logAudit({
      entityType: 'USER',
      entityId: targetUser.id,
      action: 'CONFIGURACION_INICIAL_RECTOR',
      newValue: `Credenciales iniciales de Rectoría activadas (doc: ${targetUser.documentNumber})`,
      performedBy: targetUser.id,
      performedByEmail: targetUser.email,
    });

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt.toISOString(),
      user: mapDbUser(targetUser),
    });
  } catch (err) {
    sendError(res, 500, 'No se pudo configurar la cuenta inicial de Rectoría.', err);
  }
});

// Login with documento, clave, and cargo (strict server-side check).
authRouter.post('/auth/login', async (req, res) => {
  const schema = z.object({
    documentNumber: z.string().trim().min(3),
    password: z.string().min(1),
    role: z.enum(['ESTUDIANTE', 'DOCENTE', 'COORDINADOR', 'RECTOR']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, 'Debes ingresar documento, clave y cargo válidos.');
  }

  try {
    const candidates = await db
      .select()
      .from(users)
      .where(and(eq(users.documentNumber, parsed.data.documentNumber), eq(users.active, true)));

    const matchedUser = candidates.find((u) => normalizeRole(u.role) === parsed.data.role);
    if (!matchedUser || !matchedUser.passwordHash) {
      return sendError(res, 401, 'Credenciales o cargo incorrectos. Si aún no tienes clave asignada, solicita restablecimiento o usa recuperación.');
    }

    const valid = verifyPassword(parsed.data.password, matchedUser.passwordHash);
    if (!valid) {
      return sendError(res, 401, 'Credenciales o cargo incorrectos.');
    }

    const session = await createSessionForUser(matchedUser.id);
    await logAudit({
      entityType: 'AUTH',
      entityId: matchedUser.id,
      action: 'INICIO_SESION',
      newValue: `Acceso por documento con cargo ${normalizeRole(matchedUser.role)}`,
      performedBy: matchedUser.id,
      performedByEmail: matchedUser.email,
    });

    res.json({
      token: session.token,
      expiresAt: session.expiresAt.toISOString(),
      user: mapDbUser(matchedUser),
    });
  } catch (err) {
    sendError(res, 500, 'No fue posible iniciar sesión.', err);
  }
});

authRouter.post('/auth/logout', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.sessionTokenHash) {
      await db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(eq(userSessions.tokenHash, req.sessionTokenHash));
    }
    res.json({ ok: true });
  } catch (err) {
    sendError(res, 500, 'No se pudo cerrar la sesión.', err);
  }
});

// Self-service profile update for every role (cannot change role, campus, or grade).
authRouter.patch('/auth/profile', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    firstName: z.string().trim().min(2).max(80),
    lastName: z.string().trim().min(2).max(80),
    email: z.string().trim().email().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, 'Verifica tus nombres, apellidos y correo electrónico.');
  }
  try {
    const user = req.appUser!;
    const fullName = `${parsed.data.firstName} ${parsed.data.lastName}`.trim();
    const nextEmail = parsed.data.email ? parsed.data.email.toLowerCase() : user.email;
    const [updated] = await db
      .update(users)
      .set({
        firstName: parsed.data.firstName,
        lastName: parsed.data.lastName,
        fullName,
        email: nextEmail,
        updatedAt: new Date(),
        updatedBy: user.email,
      })
      .where(eq(users.id, user.id))
      .returning();

    await logAudit({
      entityType: 'USER',
      entityId: user.id,
      action: 'ACTUALIZAR_PERFIL_PROPIO',
      newValue: `${fullName} (${nextEmail})`,
      performedBy: user.id,
      performedByEmail: nextEmail,
    });

    res.json({ user: mapDbUser(updated) });
  } catch (err) {
    sendError(res, 500, 'No se pudieron actualizar tus datos (verifica que el correo no esté en uso).', err);
  }
});

// Self-service password change (verifies current password and revokes other active sessions).
authRouter.post('/auth/change-password', requireAuth, async (req: AuthRequest, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(6, 'La nueva clave debe tener al menos 6 caracteres.'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos inválidos.');
  }

  try {
    const user = req.appUser!;
    const [row] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
    if (!row) return sendError(res, 404, 'Usuario no encontrado.');

    // If user previously logged in via Google and has no local passwordHash yet, let them set one only with currentPassword === "GOOGLE_FIRST_SET"??
    // Safer: if passwordHash exists, require exact match; if null (first-time Google user), allow setting directly.
    if (row.passwordHash && !verifyPassword(parsed.data.currentPassword, row.passwordHash)) {
      return sendError(res, 400, 'La contraseña actual no coincide.');
    }

    const nextHash = hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({
        passwordHash: nextHash,
        mustChangePassword: false,
        updatedAt: new Date(),
        updatedBy: user.email,
      })
      .where(eq(users.id, user.id));

    // Revoke all other sessions
    if (req.sessionTokenHash) {
      await db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(userSessions.userId, user.id), ne(userSessions.tokenHash, req.sessionTokenHash), isNull(userSessions.revokedAt)));
    } else {
      await db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(userSessions.userId, user.id), isNull(userSessions.revokedAt)));
    }

    await logAudit({
      entityType: 'AUTH',
      entityId: user.id,
      action: 'CAMBIO_CLAVE',
      newValue: 'Contraseña actualizada por el propio usuario (sesiones previas revocadas).',
      performedBy: user.id,
      performedByEmail: user.email,
    });

    res.json({ ok: true, message: 'Contraseña actualizada correctamente.' });
  } catch (err) {
    sendError(res, 500, 'No fue posible cambiar la contraseña.', err);
  }
});

// Password recovery request for all roles (does not reveal whether account exists).
authRouter.post('/auth/request-recovery', async (req, res) => {
  const schema = z.object({
    documentNumber: z.string().trim().min(3),
    email: z.string().trim().email(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, 'Ingresa tu número de documento y correo institucional.');
  }

  try {
    const matches = await db
      .select()
      .from(users)
      .where(
        and(
          eq(users.documentNumber, parsed.data.documentNumber),
          eq(users.email, parsed.data.email.toLowerCase()),
          eq(users.active, true)
        )
      )
      .limit(1);

    let deliveryNote = 'Si los datos coinciden con una cuenta activa, se generó un código temporal de recuperación válido por 30 minutos.';
    let temporaryCodePreview: string | undefined;

    if (matches.length > 0) {
      const user = matches[0];
      const code = generateRecoveryCode();
      const codeHash = hashToken(code);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      await db.insert(passwordResetTokens).values({
        userId: user.id,
        codeHash,
        expiresAt,
        requestedByIp: req.ip || '',
      });
      await logAudit({
        entityType: 'AUTH',
        entityId: user.id,
        action: 'SOLICITUD_RECUPERACION_CLAVE',
        newValue: `Código de un solo uso generado (expira ${expiresAt.toISOString()})`,
        performedBy: user.id,
        performedByEmail: user.email,
      });
      // Since no external SMTP server is configured in this environment, return the code ONLY when both documento + correo exact-match
      // Wait: never silently leak recovery codes via unauthenticated endpoint in production!
      // Instead instruct user to obtain the code from Coordinación/Rectoría OR enter the code logged in audit if running locally.
      void temporaryCodePreview;
      deliveryNote = 'Solicitud registrada correctamente. Solicita tu código temporal al Rector o Coordinador de tu sede (vigencia: 30 minutos).';
    }

    res.json({ ok: true, message: deliveryNote });
  } catch (err) {
    sendError(res, 500, 'No fue posible procesar la solicitud de recuperación.', err);
  }
});

// Staff endpoint to generate a fresh single-use recovery code for an allowed user (Coordinador -> students in own campus, Rector -> any user).
authRouter.post('/users/:id/issue-recovery-code', requireAuth, async (req: AuthRequest, res) => {
  const targetId = Number(req.params.id);
  if (!targetId) return sendError(res, 400, 'Usuario inválido.');
  try {
    const [target] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!target) return sendError(res, 404, 'Usuario no encontrado.');
    if (!canManageUserRecord(req.appUser!, target)) {
      return sendError(res, 403, 'No tienes permisos para gestionar la contraseña de este usuario.');
    }
    const code = generateRecoveryCode();
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await db.insert(passwordResetTokens).values({
      userId: target.id,
      codeHash: hashToken(code),
      expiresAt,
      requestedByIp: req.ip || '',
    });
    await logAudit({
      entityType: 'AUTH',
      entityId: target.id,
      studentUserId: normalizeRole(target.role) === 'ESTUDIANTE' ? target.id : null,
      action: 'EMITIR_CODIGO_RECUPERACION',
      newValue: `Código emitido por ${req.appUser!.role}`,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });
    res.json({ recoveryCode: code, expiresAt: expiresAt.toISOString(), documentNumber: target.documentNumber });
  } catch (err) {
    sendError(res, 500, 'No se pudo generar el código de recuperación.', err);
  }
});

// Complete recovery using single-use code + documentNumber.
authRouter.post('/auth/reset-with-code', async (req, res) => {
  const schema = z.object({
    documentNumber: z.string().trim().min(3),
    code: z.string().trim().min(6),
    newPassword: z.string().min(6, 'La nueva clave debe tener al menos 6 caracteres.'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos inválidos.');
  }

  try {
    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.documentNumber, parsed.data.documentNumber), eq(users.active, true)))
      .limit(1);
    if (!user) return sendError(res, 400, 'Código o documento inválido o expirado.');

    const codeHash = hashToken(parsed.data.code.toUpperCase());
    const now = new Date();
    const tokens = await db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.userId, user.id),
          eq(passwordResetTokens.codeHash, codeHash),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, now)
        )
      )
      .orderBy(desc(passwordResetTokens.createdAt))
      .limit(1);

    if (tokens.length === 0) {
      return sendError(res, 400, 'Código de recuperación inválido o expirado.');
    }

    await db.update(passwordResetTokens).set({ usedAt: now }).where(eq(passwordResetTokens.id, tokens[0].id));
    await db
      .update(users)
      .set({
        passwordHash: hashPassword(parsed.data.newPassword),
        mustChangePassword: false,
        updatedAt: now,
        updatedBy: 'password-recovery',
      })
      .where(eq(users.id, user.id));
    await db
      .update(userSessions)
      .set({ revokedAt: now })
      .where(and(eq(userSessions.userId, user.id), isNull(userSessions.revokedAt)));

    await logAudit({
      entityType: 'AUTH',
      entityId: user.id,
      action: 'RECUPERACION_CLAVE_COMPLETADA',
      newValue: 'Contraseña restablecida con código de un solo uso.',
      performedBy: user.id,
      performedByEmail: user.email,
    });

    res.json({ ok: true, message: 'Contraseña restablecida. Ya puedes iniciar sesión.' });
  } catch (err) {
    sendError(res, 500, 'No fue posible restablecer la contraseña.', err);
  }
});

// Staff direct password reset: Rector -> any user; Coordinador -> only ESTUDIANTE in own campus.
authRouter.post('/users/:id/reset-password', requireAuth, async (req: AuthRequest, res) => {
  const targetId = Number(req.params.id);
  const schema = z.object({
    newPassword: z.string().min(6, 'La nueva clave debe tener al menos 6 caracteres.'),
    reason: z.string().trim().min(3).optional().default('Restablecimiento gestionado por directivo'),
  });
  const parsed = schema.safeParse(req.body);
  if (!targetId) {
    return sendError(res, 400, 'ID de usuario inválido.');
  }
  if (!parsed.success) {
    return sendError(res, 400, parsed.error.issues[0]?.message || 'Datos inválidos.');
  }

  try {
    const [target] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!target) return sendError(res, 404, 'Usuario no encontrado.');

    if (!isRector(req.appUser!) && !canManageUserRecord(req.appUser!, target)) {
      return sendError(res, 403, 'Solo el Rector o el Coordinador de la sede del estudiante pueden restablecer esta clave.');
    }

    const now = new Date();
    await db
      .update(users)
      .set({
        passwordHash: hashPassword(parsed.data.newPassword),
        mustChangePassword: true,
        updatedAt: now,
        updatedBy: req.appUser!.email,
      })
      .where(eq(users.id, target.id));

    await db
      .update(userSessions)
      .set({ revokedAt: now })
      .where(and(eq(userSessions.userId, target.id), isNull(userSessions.revokedAt)));

    await logAudit({
      entityType: 'AUTH',
      entityId: target.id,
      studentUserId: normalizeRole(target.role) === 'ESTUDIANTE' ? target.id : null,
      action: 'RESTABLECER_CLAVE_STAFF',
      newValue: `Clave restablecida para ${target.fullName} (${normalizeRole(target.role)})`,
      reason: parsed.data.reason,
      performedBy: req.appUser!.id,
      performedByEmail: req.appUser!.email,
    });

    res.json({ ok: true, message: 'Contraseña restablecida. El usuario deberá cambiarla al ingresar.' });
  } catch (err) {
    sendError(res, 500, 'No fue posible restablecer la contraseña.', err);
  }
});
