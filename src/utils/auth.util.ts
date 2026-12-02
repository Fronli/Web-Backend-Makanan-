import { createHash, randomBytes } from 'node:crypto';
import { CookieOptions, Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'session_token';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 hari

const isProduction = process.env.NODE_ENV === 'production';

// localhost:3000 -> localhost:5000 is cross-origin but still same-site (ports are ignored),
// so the default SameSite=Lax already sends the cookie. Only switch to "none" when the
// frontend really lives on a different site; "none" is invalid without Secure.
const crossSite = process.env.COOKIE_CROSS_SITE === 'true';
const sameSite: CookieOptions['sameSite'] = crossSite ? 'none' : 'lax';

const baseCookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite,
  // Browsers treat http://localhost as a secure context, so this still works locally.
  secure: crossSite || isProduction,
  path: '/',
};

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function getSessionTokenFromRequest(req: Request): string | null {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  return typeof token === 'string' && token.length > 0 ? token : null;
}

export function setSessionCookie(res: Response, rawToken: string) {
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    ...baseCookieOptions,
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE_NAME, baseCookieOptions);
}
