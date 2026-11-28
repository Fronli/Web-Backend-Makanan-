import bcrypt from 'bcrypt';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { authSessions, registration_otp_table, users } from '../db/schema';
import { EmailDeliveryError, sendRegistrationOtp } from '../services/mail.service';
import {
  createRegistrationOtp,
  REGISTER_OTP_MAX_ATTEMPTS,
  REGISTER_OTP_RESEND_COOLDOWN_MS,
} from '../services/otp.service';
import {
  clearSessionCookie,
  generateSessionToken,
  getSessionTokenFromRequest,
  hashSessionToken,
  SESSION_TTL_MS,
  setSessionCookie,
} from '../utils/auth.util';

type AuthResult = {
  status: number;
  body: {
    success: boolean;
    message: string;
    data?: unknown;
    retry_after_seconds?: number;
  };
};

const publicUserFields = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: users.role,
};

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
}

function matchesEmail(email: string) {
  return eq(sql`lower(${users.email})`, email);
}

function respond(res: Response, result: AuthResult) {
  if (result.body.retry_after_seconds) {
    res.setHeader('Retry-After', result.body.retry_after_seconds);
  }
  return res.status(result.status).json(result.body);
}

function failure(status: number, message: string, retryAfterSeconds?: number): AuthResult {
  return {
    status,
    body: {
      success: false,
      message,
      ...(retryAfterSeconds ? { retry_after_seconds: retryAfterSeconds } : {}),
    },
  };
}

export const register = async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const { password } = body;
    const email = normalizeEmail(body.email);
    const rawName = body.name ?? body.full_name;
    const name = typeof rawName === 'string' ? rawName.trim() : '';

    if (!name || !email || typeof password !== 'string' || !password) {
      return respond(res, failure(400, 'name, email valid, dan password wajib diisi'));
    }
    if (name.length > 150 || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
      return respond(
        res,
        failure(400, 'name maksimal 150 karakter dan password harus 8–72 byte'),
      );
    }
    if (body.password_confirmation !== undefined && body.password_confirmation !== password) {
      return respond(res, failure(400, 'Konfirmasi password tidak cocok'));
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { otp, otpHash, sentAt, expiresAt } = await createRegistrationOtp();

    const result = await db.transaction(async (tx): Promise<AuthResult> => {
      const [existing] = await tx
        .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt })
        .from(users)
        .where(matchesEmail(email))
        .limit(1);

      if (existing) {
        const msg = existing.emailVerifiedAt
          ? 'Email sudah terdaftar'
          : 'Email sudah terdaftar, silakan verifikasi atau kirim ulang OTP';
        return failure(409, msg);
      }

      const [newUser] = await tx
        .insert(users)
        .values({
          name,
          email,
          passwordHash,
          role: 'client',
        })
        .returning(publicUserFields);

      if (!newUser) {
        return failure(500, 'Gagal mendaftarkan pengguna');
      }

      await tx.insert(registration_otp_table).values({
        user_id: newUser.id,
        otp_hash: otpHash,
        expires_at: expiresAt,
        attempts: 0,
        last_sent_at: sentAt,
      });

      await sendRegistrationOtp(email, otp);

      return {
        status: 201,
        body: {
          success: true,
          message: 'Registrasi berhasil. Silakan verifikasi email dengan kode OTP.',
          data: newUser,
        },
      };
    });

    return respond(res, result);
  } catch (err) {
    if (err instanceof EmailDeliveryError) {
      return respond(res, failure(503, err.message));
    }
    const pgCode =
      (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return respond(res, failure(409, 'Email sudah terdaftar'));
    }
    throw err;
  }
};

export const verifyOtp = async (req: Request, res: Response) => {
  const email = normalizeEmail(req.body?.email);
  const otp = req.body?.otp;
  if (!email || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
    return respond(res, failure(400, 'Email valid dan OTP berupa 6 digit angka wajib diisi'));
  }

  const result = await db.transaction(async (tx): Promise<AuthResult> => {
    // Verification and resend lock the same account to serialize OTP changes.
    const [user] = await tx.select().from(users).where(matchesEmail(email)).limit(1).for('update');
    if (!user) return failure(400, 'Email atau OTP tidak valid');
    if (user.emailVerifiedAt) {
      return failure(409, 'Email sudah terverifikasi. Silakan login.');
    }

    const [record] = await tx
      .select()
      .from(registration_otp_table)
      .where(eq(registration_otp_table.user_id, user.id))
      .limit(1);

    if (!record) return failure(400, 'OTP tidak ditemukan. Silakan kirim ulang OTP.');
    if (record.attempts >= REGISTER_OTP_MAX_ATTEMPTS) {
      return failure(429, 'Batas percobaan OTP tercapai. Silakan kirim ulang OTP.');
    }
    if (record.expires_at.getTime() <= Date.now()) {
      return failure(400, 'OTP sudah kedaluwarsa. Silakan kirim ulang OTP.');
    }

    const isOtpValid = await bcrypt.compare(otp, record.otp_hash);
    if (!isOtpValid) {
      const nextAttempts = record.attempts + 1;
      await tx
        .update(registration_otp_table)
        .set({ attempts: nextAttempts })
        .where(eq(registration_otp_table.user_id, user.id));

      if (nextAttempts >= REGISTER_OTP_MAX_ATTEMPTS) {
        return failure(429, 'Batas percobaan OTP tercapai. Silakan kirim ulang OTP.');
      }
      return failure(400, 'Email atau OTP tidak valid');
    }

    const [verifiedUser] = await tx
      .update(users)
      .set({ emailVerifiedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning(publicUserFields);

    await tx
      .delete(registration_otp_table)
      .where(eq(registration_otp_table.user_id, user.id));

    return {
      status: 200,
      body: {
        success: true,
        message: 'Email berhasil diverifikasi. Silakan login.',
        data: verifiedUser,
      },
    };
  });

  return respond(res, result);
};

export const resendOtp = async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return respond(res, failure(400, 'Email valid wajib diisi'));
    }

    const result = await db.transaction(async (tx): Promise<AuthResult> => {
      const [user] = await tx.select().from(users).where(matchesEmail(email)).limit(1).for('update');
      if (!user) {
        return failure(400, 'Email tidak ditemukan');
      }
      if (user.emailVerifiedAt) {
        return failure(409, 'Email sudah terverifikasi. Silakan login.');
      }

      const [record] = await tx
        .select()
        .from(registration_otp_table)
        .where(eq(registration_otp_table.user_id, user.id))
        .limit(1);

      if (record) {
        const elapsedMs = Date.now() - record.last_sent_at.getTime();
        if (elapsedMs < REGISTER_OTP_RESEND_COOLDOWN_MS) {
          const retryAfterSeconds = Math.ceil(
            (REGISTER_OTP_RESEND_COOLDOWN_MS - elapsedMs) / 1000,
          );
          return failure(
            429,
            `Tunggu ${retryAfterSeconds} detik sebelum mengirim ulang OTP.`,
            retryAfterSeconds,
          );
        }
      }

      const { otp, otpHash, sentAt, expiresAt } = await createRegistrationOtp();

      await tx
        .insert(registration_otp_table)
        .values({
          user_id: user.id,
          otp_hash: otpHash,
          expires_at: expiresAt,
          attempts: 0,
          last_sent_at: sentAt,
        })
        .onConflictDoUpdate({
          target: registration_otp_table.user_id,
          set: {
            otp_hash: otpHash,
            expires_at: expiresAt,
            attempts: 0,
            last_sent_at: sentAt,
          },
        });

      await sendRegistrationOtp(email, otp);

      return {
        status: 200,
        body: {
          success: true,
          message: 'OTP baru berhasil dikirim.',
        },
      };
    });

    return respond(res, result);
  } catch (err) {
    if (err instanceof EmailDeliveryError) {
      return respond(res, failure(503, err.message));
    }
    throw err;
  }
};

export const login = async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;

    if (!email || typeof password !== 'string' || !password) {
      return respond(res, failure(400, 'Email valid dan password wajib diisi'));
    }

    const [user] = await db
      .select({
        ...publicUserFields,
        passwordHash: users.passwordHash,
        isActive: users.isActive,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(and(matchesEmail(email), isNull(users.deletedAt)))
      .limit(1);

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return respond(res, failure(401, 'Email atau password salah'));
    }
    if (!user.isActive) {
      return respond(res, failure(403, 'Akun Anda sedang dinonaktifkan'));
    }
    if (!user.emailVerifiedAt) {
      return respond(
        res,
        failure(403, 'Email belum terverifikasi. Silakan verifikasi OTP terlebih dahulu.'),
      );
    }

    const rawToken = generateSessionToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

    await db.transaction(async (tx) => {
      await tx.update(users).set({ lastLoginAt: now }).where(eq(users.id, user.id));
      await tx.insert(authSessions).values({
        userId: user.id,
        tokenHash: hashSessionToken(rawToken),
        expiresAt,
      });
    });

    setSessionCookie(res, rawToken);

    return respond(res, {
      status: 200,
      body: {
        success: true,
        message: 'Login berhasil',
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
          },
        },
      },
    });
  } catch (error) {
    console.error('Login gagal:', error);
    return respond(res, failure(500, 'Terjadi kesalahan pada server'));
  }
};

export const logout = async (req: Request, res: Response) => {
  const rawToken = getSessionTokenFromRequest(req);
  if (rawToken) {
    await db
      .update(authSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(authSessions.tokenHash, hashSessionToken(rawToken)),
          isNull(authSessions.revokedAt),
        ),
      );
  }

  clearSessionCookie(res);
  return respond(res, {
    status: 200,
    body: {
      success: true,
      message: 'Logout berhasil',
    },
  });
};

export const me = async (req: Request, res: Response) => {
  return respond(res, {
    status: 200,
    body: {
      success: true,
      message: 'Data pengguna berhasil diambil',
      data: { user: req.user },
    },
  });
};
