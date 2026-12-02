import { createHash } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { Request } from 'express';
import { db } from '../db/db';
import { idempotencyKeys } from '../db/schema';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

type StoredResult = {
  responseStatus: number;
  responseBody: unknown;
};

export function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');
}

export function getIdempotencyKey(req: Request): string | null {
  const key = req.get('Idempotency-Key');
  if (!key) return null;
  const trimmed = key.trim();
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null;
}

/**
 * Returns the stored response when the same user replays the same key with the same body.
 * A different body with the same key is a conflict, per spec 11.3.
 */
export async function findIdempotentReplay(input: {
  userId: string;
  scope: string;
  key: string;
  requestHash: string;
}): Promise<StoredResult | { conflict: true } | null> {
  const [record] = await db
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, input.userId),
        eq(idempotencyKeys.scope, input.scope),
        eq(idempotencyKeys.key, input.key),
        gt(idempotencyKeys.expiresAt, new Date()),
      ),
    )
    .limit(1);

  if (!record) return null;

  if (record.requestHash !== input.requestHash) return { conflict: true };

  // A request that is still being processed cannot be replayed yet.
  if (record.status !== 'completed' || record.responseBodyRedacted === null) return null;

  return {
    responseStatus: record.responseStatus ?? 200,
    responseBody: record.responseBodyRedacted,
  };
}

export async function storeIdempotentResult(input: {
  userId: string;
  scope: string;
  key: string;
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
  orderId?: string;
}) {
  const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
  const body = (input.responseBody ?? {}) as Record<string, unknown>;

  await db
    .insert(idempotencyKeys)
    .values({
      userId: input.userId,
      scope: input.scope,
      key: input.key,
      requestHash: input.requestHash,
      status: 'completed',
      orderId: input.orderId ?? null,
      responseStatus: input.responseStatus,
      responseBodyRedacted: body,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [idempotencyKeys.userId, idempotencyKeys.scope, idempotencyKeys.key],
      set: {
        requestHash: input.requestHash,
        status: 'completed',
        orderId: input.orderId ?? null,
        responseStatus: input.responseStatus,
        responseBodyRedacted: body,
        expiresAt,
        updatedAt: new Date(),
      },
    });
}
