import { and, eq, gt, isNull } from 'drizzle-orm';
import { NextFunction, Request, Response } from 'express';
import { db } from '../db/db';
import { authSessions, users } from '../db/schema';
import {
  clearSessionCookie,
  getSessionTokenFromRequest,
  hashSessionToken,
} from '../utils/auth.util';

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: 'client' | 'admin';
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionId?: string;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const rawToken = getSessionTokenFromRequest(req);
  if (!rawToken) {
    return res.status(401).json({ success: false, message: 'Silakan login terlebih dahulu' });
  }

  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const [session] = await db
    .select({
      sessionId: authSessions.id,
      userId: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
    })
    .from(authSessions)
    .innerJoin(users, eq(authSessions.userId, users.id))
    .where(
      and(
        eq(authSessions.tokenHash, tokenHash),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now),
        eq(users.isActive, true),
        isNull(users.deletedAt),
      ),
    )
    .limit(1);

  if (!session) {
    clearSessionCookie(res);
    return res.status(401).json({ success: false, message: 'Sesi tidak valid atau sudah kedaluwarsa' });
  }

  req.user = {
    id: session.userId,
    name: session.name,
    email: session.email,
    role: session.role,
  };
  req.sessionId = session.sessionId;

  void db
    .update(authSessions)
    .set({ lastSeenAt: now })
    .where(eq(authSessions.id, session.sessionId))
    .catch(() => {});

  return next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Silakan login terlebih dahulu' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Akses ditolak' });
  }
  return next();
}

// Customer-facing order endpoints must not be usable by an admin acting as a buyer.
export function requireCustomer(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: 'Silakan login terlebih dahulu' });
  }
  if (req.user.role !== 'client') {
    return res.status(403).json({ success: false, message: 'Akses ditolak' });
  }
  return next();
}
