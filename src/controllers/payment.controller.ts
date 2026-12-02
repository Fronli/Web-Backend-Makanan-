import { and, desc, eq } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { orders, paymentAttempts } from '../db/schema';
import { createQrisCharge, getTransactionStatus } from '../services/midtrans.service';
import { findOwnedOrder } from '../services/order.service';
import { settlePaid } from '../services/payment.service';
import {
  findIdempotentReplay,
  getIdempotencyKey,
  hashPayload,
  storeIdempotentResult,
} from '../services/idempotency.service';
import { isUuid } from '../utils/validation.util';

const ENVIRONMENT = process.env.MIDTRANS_ENVIRONMENT === 'production' ? 'production' : 'sandbox';

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function requestId(req: Request) {
  return String(req.get('x-request-id') || crypto.randomUUID());
}

function serializeAttempt(attempt: typeof paymentAttempts.$inferSelect) {
  return {
    order_id: attempt.orderId,
    payment_id: attempt.id,
    provider: attempt.provider,
    payment_type: 'qris',
    payment_status: attempt.paymentStatus,
    qr_string: attempt.qrString,
    qr_url: attempt.qrUrl,
    expires_at: attempt.expiresAt,
  };
}

export const createPayment = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const order = await findOwnedOrder(id, req.user!.id);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  // Unique index on the active attempt already prevents double billing; the key makes replays deterministic.
  const idempotencyKey = getIdempotencyKey(req);
  const scope = `POST /orders/${id}/payment`;
  if (idempotencyKey) {
    const replay = await findIdempotentReplay({
      userId: req.user!.id,
      scope,
      key: idempotencyKey,
      requestHash: hashPayload({}),
    });

    if (replay && 'conflict' in replay) {
      return fail(
        res,
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key sudah dipakai dengan payload berbeda.',
      );
    }
    if (replay) return res.status(replay.responseStatus).json(replay.responseBody);
  }

  if (order.paymentStatus === 'paid') {
    return fail(res, 409, 'ORDER_ALREADY_PAID', 'Pesanan sudah dibayar.');
  }
  if (order.orderStatus !== 'awaiting_payment') {
    return fail(res, 409, 'ORDER_NOT_PAYABLE', 'Pesanan tidak dapat dibayar pada status ini.');
  }

  const [active] = await db
    .select()
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.orderId, id), eq(paymentAttempts.isActive, true)))
    .limit(1);

  // Reuse the live QR instead of charging twice for the same order.
  if (active?.qrString && active.expiresAt > new Date()) {
    return res.status(200).json({ data: serializeAttempt(active) });
  }

  if (active) {
    await db
      .update(paymentAttempts)
      .set({ isActive: false, paymentStatus: active.qrString ? 'expired' : 'failed', updatedAt: new Date() })
      .where(eq(paymentAttempts.id, active.id));
  }

  const providerOrderId = `${order.orderNumber}-${Date.now()}`;
  const expiresAt = new Date(Math.min(order.paymentExpiresAt.getTime(), Date.now() + 15 * 60 * 1000));

  const [attempt] = await db
    .insert(paymentAttempts)
    .values({
      orderId: id,
      environment: ENVIRONMENT,
      providerOrderId,
      amount: order.total,
      expiresAt,
      paymentStatus: 'pending',
      initializationStatus: 'initializing',
      isActive: true,
    })
    .returning();

  const charge = await createQrisCharge({ orderId: providerOrderId, amount: order.total });

  if (!charge) {
    // Outcome unknown: keep the attempt active so a later sync can reconcile it.
    await db
      .update(paymentAttempts)
      .set({ initializationStatus: 'unknown', updatedAt: new Date() })
      .where(eq(paymentAttempts.id, attempt!.id));

    return res.status(202).json({
      error: {
        code: 'PAYMENT_INITIALIZING',
        message: 'Pembayaran sedang dibuat. Periksa status beberapa saat lagi.',
      },
      data: { payment_id: attempt!.id },
    });
  }

  const [updated] = await db
    .update(paymentAttempts)
    .set({
      providerTransactionId: charge.transactionId || null,
      providerStatus: charge.transactionStatus,
      fraudStatus: charge.fraudStatus,
      paymentType: 'qris',
      qrString: charge.qrString,
      qrUrl: charge.qrUrl,
      initializationStatus: 'ready',
      ...(charge.expiryTime ? { expiresAt: charge.expiryTime } : {}),
      updatedAt: new Date(),
    })
    .where(eq(paymentAttempts.id, attempt!.id))
    .returning();

  await db
    .update(orders)
    .set({ paymentStatus: 'pending', updatedAt: new Date() })
    .where(eq(orders.id, id));

  const responseBody = { data: serializeAttempt(updated!) };

  if (idempotencyKey) {
    await storeIdempotentResult({
      userId: req.user!.id,
      scope,
      key: idempotencyKey,
      requestHash: hashPayload({}),
      responseStatus: 201,
      responseBody,
      orderId: id,
    });
  }

  return res.status(201).json(responseBody);
};

export const syncPayment = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const order = await findOwnedOrder(id, req.user!.id);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  if (order.paymentStatus === 'paid') {
    return res.status(200).json({
      data: { order_id: id, payment_status: 'paid', order_status: order.orderStatus },
    });
  }

  const [attempt] = await db
    .select()
    .from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, id))
    .orderBy(desc(paymentAttempts.createdAt))
    .limit(1);

  if (!attempt) return fail(res, 404, 'PAYMENT_NOT_FOUND', 'Belum ada pembayaran untuk pesanan ini.');

  const status = await getTransactionStatus(attempt.providerOrderId);
  if (!status) {
    return fail(
      res,
      502,
      'PROVIDER_UNAVAILABLE',
      'Status pembayaran belum dapat diperiksa. Coba beberapa saat lagi.',
    );
  }

  const isPaid =
    status.transactionStatus === 'settlement' ||
    (status.transactionStatus === 'capture' && status.fraudStatus === 'accept');

  if (isPaid) {
    await db.transaction(async (tx) => {
      await settlePaid(
        tx,
        attempt,
        {
          transactionStatus: status.transactionStatus,
          fraudStatus: status.fraudStatus,
          transactionId: status.transactionId,
        },
        { userId: req.user!.id, source: 'client', requestId: requestId(req) },
      );
    });

    return res.status(200).json({
      data: { order_id: id, payment_status: 'paid', order_status: 'paid' },
    });
  }

  const isExpired = status.transactionStatus === 'expire';
  await db
    .update(paymentAttempts)
    .set({
      providerStatus: status.transactionStatus,
      fraudStatus: status.fraudStatus,
      lastSyncedAt: new Date(),
      ...(isExpired ? { paymentStatus: 'expired', isActive: false } : {}),
      updatedAt: new Date(),
    })
    .where(eq(paymentAttempts.id, attempt.id));

  return res.status(200).json({
    data: {
      order_id: id,
      payment_status: isExpired ? 'expired' : attempt.paymentStatus,
      order_status: order.orderStatus,
    },
  });
};
