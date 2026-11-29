import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/db';
import { orders, paymentAttempts, pickupVerifications } from '../db/schema';
import { recordStatusHistory } from './order.service';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function keyFor(secret: string) {
  return createHash('sha256').update(secret).digest();
}

// Falls back to JWT_SECRET so local/dev setups keep working without extra env vars.
function pickupSecret(): string {
  const secret = process.env.PICKUP_CODE_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('PICKUP_CODE_SECRET atau JWT_SECRET wajib diset untuk kode pengambilan');
  return secret;
}

/** AES-256-GCM: iv + auth tag + ciphertext, base64. Reversible only by the server. */
export function encryptPickupCode(code: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(pickupSecret()), iv);
  const encrypted = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

export function decryptPickupCode(payload: string): string {
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const encrypted = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', keyFor(pickupSecret()), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/** HMAC binds the code to its order so a stolen hash cannot be reused on another order. */
export function hmacPickupCode(orderId: string, code: string): string {
  return createHmac('sha256', keyFor(pickupSecret())).update(`${orderId}:${code}`).digest('hex');
}

export function pickupCodeMatches(orderId: string, code: string, storedHmac: string): boolean {
  const expected = Buffer.from(hmacPickupCode(orderId, code), 'utf8');
  const received = Buffer.from(storedHmac, 'utf8');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function issuePickupCode(tx: Tx, orderId: string): Promise<void> {
  const [existing] = await tx
    .select({ id: pickupVerifications.id })
    .from(pickupVerifications)
    .where(eq(pickupVerifications.orderId, orderId))
    .limit(1);

  if (existing) return;

  // Crypto-random so the 10.000 possibilities are not guessable from the order number.
  const code = String(randomInt(0, 10000)).padStart(4, '0');

  await tx.insert(pickupVerifications).values({
    orderId,
    codeCiphertext: encryptPickupCode(code),
    codeHmac: hmacPickupCode(orderId, code),
    encryptionKeyVersion: 'v1',
    hmacKeyVersion: 'v1',
  });
}

export type ProviderStatus = {
  transactionStatus: string;
  fraudStatus: string | null;
  transactionId: string | null;
};

/**
 * Applies a validated paid state to the attempt and order, then issues the pickup code.
 * Called by both webhook and manual sync, so the transition stays identical.
 */
export async function settlePaid(
  tx: Tx,
  attempt: typeof paymentAttempts.$inferSelect,
  provider: ProviderStatus,
  actor: { userId: string | null; source: 'client' | 'admin' | 'webhook' | 'worker'; requestId: string },
): Promise<void> {
  const now = new Date();

  await tx
    .update(paymentAttempts)
    .set({
      paymentStatus: 'paid',
      providerStatus: provider.transactionStatus,
      fraudStatus: provider.fraudStatus,
      ...(provider.transactionId ? { providerTransactionId: provider.transactionId } : {}),
      isActive: false,
      paidAt: now,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(paymentAttempts.id, attempt.id));

  await tx
    .update(orders)
    .set({
      orderStatus: 'paid',
      paymentStatus: 'paid',
      fulfillmentPaymentId: attempt.id,
      paidAt: now,
      updatedAt: now,
    })
    .where(eq(orders.id, attempt.orderId));

  await recordStatusHistory(
    {
      orderId: attempt.orderId,
      statusType: 'payment',
      fromValue: attempt.paymentStatus,
      toValue: 'paid',
      actorUserId: actor.userId,
      source: actor.source,
      requestId: actor.requestId,
    },
    tx,
  );

  await recordStatusHistory(
    {
      orderId: attempt.orderId,
      statusType: 'order',
      fromValue: 'awaiting_payment',
      toValue: 'paid',
      actorUserId: actor.userId,
      source: actor.source,
      requestId: actor.requestId,
    },
    tx,
  );

  await issuePickupCode(tx, attempt.orderId);
}
