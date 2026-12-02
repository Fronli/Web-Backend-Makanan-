import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { orders, paymentAttempts, paymentWebhookEvents } from '../db/schema';
import { getTransactionStatus, verifyWebhookSignature } from '../services/midtrans.service';
import { settlePaid } from '../services/payment.service';

const ENVIRONMENT = process.env.MIDTRANS_ENVIRONMENT === 'production' ? 'production' : 'sandbox';

/**
 * Midtrans notification endpoint. Uses the raw provider payload, not the app envelope.
 * Always answers 200 once the event is stored, so the provider stops retrying.
 */
export const handleMidtransNotification = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const orderId = String(body.order_id ?? '');
  const statusCode = String(body.status_code ?? '');
  const grossAmount = String(body.gross_amount ?? '');
  const signatureKey = String(body.signature_key ?? '');
  const transactionStatus = String(body.transaction_status ?? '');

  if (!orderId || !statusCode || !grossAmount || !signatureKey) {
    return res.status(400).json({ error: { code: 'INVALID_PAYLOAD', message: 'Payload tidak lengkap.' } });
  }

  const signatureValid = verifyWebhookSignature({ orderId, statusCode, grossAmount, signatureKey });
  if (!signatureValid) {
    return res.status(403).json({ error: { code: 'INVALID_SIGNATURE', message: 'Signature tidak valid.' } });
  }

  const [attempt] = await db
    .select()
    .from(paymentAttempts)
    .where(eq(paymentAttempts.providerOrderId, orderId))
    .limit(1);

  // Unknown orders are recorded for reconciliation but never create anything.
  const fingerprint = createHash('sha256')
    .update(`${orderId}|${transactionStatus}|${statusCode}|${grossAmount}|${body.transaction_id ?? ''}`)
    .digest('hex');

  const [existingEvent] = await db
    .select({ id: paymentWebhookEvents.id })
    .from(paymentWebhookEvents)
    .where(eq(paymentWebhookEvents.fingerprint, fingerprint))
    .limit(1);

  if (existingEvent) {
    return res.status(200).json({ message: 'Duplikat diabaikan.' });
  }

  await db.insert(paymentWebhookEvents).values({
    environment: ENVIRONMENT,
    fingerprint,
    providerOrderId: orderId,
    providerTransactionId: body.transaction_id ? String(body.transaction_id) : null,
    paymentAttemptId: attempt?.id ?? null,
    providerStatus: transactionStatus,
    grossAmountRaw: grossAmount,
    payloadRedacted: {
      order_id: orderId,
      transaction_id: body.transaction_id ?? null,
      transaction_status: transactionStatus,
      fraud_status: body.fraud_status ?? null,
      status_code: statusCode,
      gross_amount: grossAmount,
      transaction_time: body.transaction_time ?? null,
    },
    processingStatus: attempt ? 'received' : 'ignored',
  });

  if (!attempt) {
    return res.status(200).json({ message: 'Event dicatat untuk rekonsiliasi.' });
  }

  // The callback may never change the recorded amount: compare decimal-exact first.
  const callbackAmount = Number(grossAmount);
  if (!Number.isFinite(callbackAmount) || Math.round(callbackAmount) !== attempt.amount) {
    await db
      .update(paymentWebhookEvents)
      .set({ processingStatus: 'dead_letter', lastErrorCode: 'AMOUNT_MISMATCH' })
      .where(eq(paymentWebhookEvents.fingerprint, fingerprint));

    return res.status(200).json({ message: 'Nominal tidak cocok. Event disimpan untuk pemeriksaan.' });
  }

  // Confirm with the provider before touching money-related state.
  const providerStatus = await getTransactionStatus(orderId);
  const authoritativeStatus = providerStatus?.transactionStatus ?? transactionStatus;
  const authoritativeFraud = providerStatus?.fraudStatus ?? (body.fraud_status ? String(body.fraud_status) : null);

  const isPaid =
    authoritativeStatus === 'settlement' ||
    (authoritativeStatus === 'capture' && authoritativeFraud === 'accept');

  const [order] = await db.select().from(orders).where(eq(orders.id, attempt.orderId)).limit(1);
  if (!order) return res.status(200).json({ message: 'Order tidak dikenal.' });

  if (isPaid) {
    // Late payment after cancellation still records the money but needs manual review.
    const latePayment = order.orderStatus === 'cancelled' || order.orderStatus === 'expired';

    await db.transaction(async (tx) => {
      if (latePayment) {
        const now = new Date();
        await tx
          .update(paymentAttempts)
          .set({
            paymentStatus: 'paid',
            providerStatus: authoritativeStatus,
            fraudStatus: authoritativeFraud,
            isActive: false,
            paidAt: now,
            updatedAt: now,
          })
          .where(eq(paymentAttempts.id, attempt.id));

        await tx
          .update(orders)
          .set({
            paymentStatus: 'paid',
            requiresReview: true,
            reviewReason: 'Pembayaran diterima setelah pesanan dibatalkan atau kedaluwarsa.',
            paidAt: now,
            updatedAt: now,
          })
          .where(eq(orders.id, order.id));
        return;
      }

      if (order.paymentStatus === 'paid') return;

      await settlePaid(
        tx,
        attempt,
        {
          transactionStatus: authoritativeStatus,
          fraudStatus: authoritativeFraud,
          transactionId: providerStatus?.transactionId ?? null,
        },
        { userId: null, source: 'webhook', requestId: fingerprint.slice(0, 32) },
      );
    });

    return res.status(200).json({ message: 'Pembayaran diproses.' });
  }

  if (authoritativeStatus === 'expire') {
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(paymentAttempts)
        .set({ paymentStatus: 'expired', providerStatus: authoritativeStatus, isActive: false, updatedAt: now })
        .where(eq(paymentAttempts.id, attempt.id));

      // Never downgrade an order that was already paid.
      if (order.orderStatus === 'awaiting_payment') {
        await tx
          .update(orders)
          .set({ orderStatus: 'expired', expiredAt: now, updatedAt: now })
          .where(eq(orders.id, order.id));
      }
    });
    return res.status(200).json({ message: 'Pembayaran kedaluwarsa.' });
  }

  // Provider-failed attempts. The order is only closed if it was never paid.
  if (authoritativeStatus === 'deny' || authoritativeStatus === 'failure') {
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(paymentAttempts)
        .set({ paymentStatus: 'failed', providerStatus: authoritativeStatus, isActive: false, updatedAt: now })
        .where(eq(paymentAttempts.id, attempt.id));

      if (order.orderStatus === 'awaiting_payment') {
        await tx
          .update(orders)
          .set({ orderStatus: 'cancelled', cancelledAt: now, updatedAt: now })
          .where(eq(orders.id, order.id));
      }
    });
    return res.status(200).json({ message: 'Pembayaran gagal.' });
  }

  if (authoritativeStatus === 'cancel') {
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(paymentAttempts)
        .set({ paymentStatus: 'cancelled', providerStatus: authoritativeStatus, isActive: false, updatedAt: now })
        .where(eq(paymentAttempts.id, attempt.id));

      if (order.orderStatus === 'awaiting_payment') {
        await tx
          .update(orders)
          .set({ orderStatus: 'cancelled', cancelledAt: now, updatedAt: now })
          .where(eq(orders.id, order.id));
      }
    });
    return res.status(200).json({ message: 'Pembayaran dibatalkan.' });
  }

  // Money going back out: record it and block the handover until handled.
  if (
    authoritativeStatus === 'refund' ||
    authoritativeStatus === 'partial_refund' ||
    authoritativeStatus === 'chargeback' ||
    authoritativeStatus === 'partial_chargeback'
  ) {
    const now = new Date();
    const paymentStatus =
      authoritativeStatus === 'refund'
        ? 'refunded'
        : authoritativeStatus === 'partial_refund'
          ? 'partially_refunded'
          : 'disputed';

    await db.transaction(async (tx) => {
      await tx
        .update(paymentAttempts)
        .set({
          paymentStatus,
          providerStatus: authoritativeStatus,
          isActive: false,
          lastSyncedAt: now,
          updatedAt: now,
        })
        .where(eq(paymentAttempts.id, attempt.id));

      await tx
        .update(orders)
        .set({
          paymentStatus,
          requiresReview: true,
          reviewReason: `Pembayaran ${authoritativeStatus} dari provider perlu penanganan admin.`,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));
    });
    return res.status(200).json({ message: 'Perubahan dana dicatat untuk peninjauan.' });
  }

  await db
    .update(paymentAttempts)
    .set({
      providerStatus: authoritativeStatus,
      fraudStatus: authoritativeFraud,
      lastSyncedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(paymentAttempts.id, attempt.id));

  return res.status(200).json({ message: 'Status diperbarui.' });
};
