import { and, count, desc, eq, gte, ilike, inArray, isNull, lte, or, type SQL } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import {
  auditLogs,
  orderItems,
  orderStatusHistories,
  orders,
  paymentAttempts,
  pickupVerifications,
  users,
} from '../db/schema';
import { getTransactionStatus } from '../services/midtrans.service';
import { pickupCodeMatches } from '../services/payment.service';
import { ALLOWED_ORDER_TRANSITIONS, recordStatusHistory } from '../services/order.service';
import { isUuid } from '../utils/validation.util';

const MAX_CODE_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;

type FieldErrors = Record<string, string[]>;

function invalid(res: Response, fields: FieldErrors) {
  return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields } });
}

function fail(res: Response, status: number, code: string, message: string, extra?: object) {
  return res.status(status).json({ error: { code, message, ...extra } });
}

function requestId(req: Request) {
  return String(req.get('x-request-id') || crypto.randomUUID());
}

function pagination(query: Request['query']) {
  const page = Math.max(1, Number(query.page) || 1);
  const perPage = Math.min(100, Math.max(1, Number(query.per_page) || 20));
  return { page, perPage, offset: (page - 1) * perPage };
}

function listMeta(page: number, perPage: number, total: number) {
  return { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) };
}

/** Parses YYYY-MM-DD as an Asia/Jakarta day boundary and returns the UTC equivalent. */
function jakartaBoundary(value: unknown, endOfDay: boolean): Date | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;

  const base = new Date(`${value}T00:00:00+07:00`);
  if (Number.isNaN(base.getTime())) return null;

  return endOfDay ? new Date(base.getTime() + 24 * 60 * 60 * 1000 - 1) : base;
}

function serializeOrderRow(
  order: typeof orders.$inferSelect,
  items: (typeof orderItems.$inferSelect)[],
  customer: { name: string; email: string } | null,
) {
  return {
    id: order.id,
    order_number: order.orderNumber,
    order_status: order.orderStatus,
    payment_status: order.paymentStatus,
    requires_review: order.requiresReview,
    review_reason: order.reviewReason,
    customer: customer
      ? { id: order.customerId, name: order.customerName, email: customer.email }
      : { id: order.customerId, name: order.customerName, email: null },
    customer_phone: order.customerPhone,
    notes: order.notes,
    items: items.map((item) => ({
      menu_id: item.menuId,
      menu_name: item.menuName,
      unit_price: item.unitPrice,
      quantity: item.quantity,
      line_total: item.lineTotal,
      notes: item.notes,
    })),
    subtotal: order.subtotal,
    tax_amount: order.taxAmount,
    service_fee: order.serviceFee,
    total: order.total,
    currency: order.currency,
    payment_expires_at: order.paymentExpiresAt,
    paid_at: order.paidAt,
    preparing_at: order.preparingAt,
    ready_at: order.readyAt,
    completed_at: order.completedAt,
    created_at: order.createdAt,
  };
}

export const listAdminOrders = async (req: Request, res: Response) => {
  const fields: FieldErrors = {};
  const { order_status, payment_status, requires_review, q } = req.query;

  const dateFrom = jakartaBoundary(req.query.date_from, false);
  const dateTo = jakartaBoundary(req.query.date_to, true);
  if (dateFrom === null) fields.date_from = ['date_from harus berformat YYYY-MM-DD.'];
  if (dateTo === null) fields.date_to = ['date_to harus berformat YYYY-MM-DD.'];

  let reviewFilter: boolean | undefined;
  if (requires_review !== undefined) {
    if (requires_review === 'true') reviewFilter = true;
    else if (requires_review === 'false') reviewFilter = false;
    else fields.requires_review = ['requires_review harus bernilai true atau false.'];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const search =
    typeof q === 'string' && q.trim()
      ? `%${q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`
      : null;

  const where = and(
    order_status !== undefined
      ? eq(orders.orderStatus, String(order_status) as typeof orders.$inferSelect.orderStatus)
      : undefined,
    payment_status !== undefined
      ? eq(orders.paymentStatus, String(payment_status) as typeof orders.$inferSelect.paymentStatus)
      : undefined,
    reviewFilter !== undefined ? eq(orders.requiresReview, reviewFilter) : undefined,
    dateFrom instanceof Date ? gte(orders.createdAt, dateFrom) : undefined,
    dateTo instanceof Date ? lte(orders.createdAt, dateTo) : undefined,
    search ? or(ilike(orders.orderNumber, search), ilike(orders.customerName, search)) : undefined,
  );

  const { page, perPage, offset } = pagination(req.query);

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(orders).where(where),
  ]);

  const ids = rows.map((row) => row.id);
  const items = ids.length
    ? await db.select().from(orderItems).where(inArray(orderItems.orderId, ids))
    : [];

  return res.status(200).json({
    data: rows.map((order) =>
      serializeOrderRow(
        order,
        items.filter((item) => item.orderId === order.id),
        null,
      ),
    ),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const getAdminOrder = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const [order] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const [items, attempts, history, [customer]] = await Promise.all([
    db.select().from(orderItems).where(eq(orderItems.orderId, id)),
    db
      .select()
      .from(paymentAttempts)
      .where(eq(paymentAttempts.orderId, id))
      .orderBy(desc(paymentAttempts.createdAt)),
    db
      .select({
        statusType: orderStatusHistories.statusType,
        fromValue: orderStatusHistories.fromValue,
        toValue: orderStatusHistories.toValue,
        source: orderStatusHistories.source,
        reason: orderStatusHistories.reason,
        createdAt: orderStatusHistories.createdAt,
      })
      .from(orderStatusHistories)
      .where(eq(orderStatusHistories.orderId, id))
      .orderBy(desc(orderStatusHistories.createdAt)),
    db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, order.customerId))
      .limit(1),
  ]);

  const latest = attempts[0];

  // The pickup code is deliberately absent here: admins verify it, never read it.
  return res.status(200).json({
    data: {
      ...serializeOrderRow(order, items, customer ?? null),
      payment: latest
        ? {
            id: latest.id,
            provider_order_id: latest.providerOrderId,
            provider_transaction_id: latest.providerTransactionId,
            status: latest.paymentStatus,
            provider_status: latest.providerStatus,
            fraud_status: latest.fraudStatus,
            amount: latest.amount,
            expires_at: latest.expiresAt,
            paid_at: latest.paidAt,
          }
        : null,
      payment_attempts: attempts.map((a) => ({
        id: a.id,
        status: a.paymentStatus,
        provider_status: a.providerStatus,
        is_active: a.isActive,
        created_at: a.createdAt,
      })),
      status_history: history,
    },
  });
};

export const updateOrderStatus = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const body = req.body ?? {};
  const { order_status } = body;

  if (order_status !== 'preparing' && order_status !== 'ready') {
    return invalid(res, {
      order_status: ['order_status hanya boleh preparing atau ready pada endpoint ini.'],
    });
  }

  const [order] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  if (!ALLOWED_ORDER_TRANSITIONS[order.orderStatus]?.includes(order_status)) {
    return fail(
      res,
      409,
      'INVALID_ORDER_TRANSITION',
      `Tidak dapat mengubah status ${order.orderStatus} menjadi ${order_status}.`,
    );
  }

  if (order.paymentStatus !== 'paid') {
    return fail(res, 409, 'PAYMENT_NOT_PAID', 'Pembayaran belum lunas.');
  }
  if (order.requiresReview) {
    return fail(res, 409, 'PICKUP_BLOCKED', 'Pesanan sedang dalam peninjauan.');
  }

  const now = new Date();
  const [updated] = await db.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({
        orderStatus: order_status,
        ...(order_status === 'preparing' ? { preparingAt: now } : { readyAt: now }),
        updatedAt: now,
      })
      .where(and(eq(orders.id, id), eq(orders.orderStatus, order.orderStatus)))
      .returning();

    if (!rows.length) return [];

    await recordStatusHistory(
      {
        orderId: id,
        statusType: 'order',
        fromValue: order.orderStatus,
        toValue: order_status,
        actorUserId: req.user!.id,
        source: 'admin',
        requestId: requestId(req),
      },
      tx,
    );

    await tx.insert(auditLogs).values({
      actorUserId: req.user!.id,
      source: 'admin',
      action: `order.status.${order_status}`,
      entityType: 'order',
      entityId: id,
      orderId: id,
      requestId: requestId(req),
      changesRedacted: { from: order.orderStatus, to: order_status },
    });

    return rows;
  });

  if (!updated) {
    return fail(res, 409, 'ORDER_STATUS_CHANGED', 'Status pesanan berubah. Muat ulang lalu coba lagi.');
  }

  return res.status(200).json({
    data: {
      id,
      order_status: updated.orderStatus,
      payment_status: updated.paymentStatus,
    },
    message: `Status pesanan diubah menjadi ${updated.orderStatus}`,
  });
};

/**
 * Verifies the 4-digit pickup code and closes the order atomically.
 * Failed attempts are recorded even though the request fails, per spec.
 */
export const completeOrder = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const { pickup_code } = req.body ?? {};
  if (typeof pickup_code !== 'string' || !/^\d{4}$/.test(pickup_code)) {
    return invalid(res, { pickup_code: ['pickup_code wajib berupa 4 digit angka.'] });
  }

  type Outcome =
    | { kind: 'ok'; completedAt: Date }
    | { kind: 'not_found' }
    | { kind: 'conflict'; code: string; message: string }
    | { kind: 'wrong_code'; attemptsLeft: number }
    | { kind: 'locked'; retryAfter: number };

  const outcome = await db.transaction(async (tx): Promise<Outcome> => {
    // Lock the order first, then the pickup row, keeping a consistent lock order.
    const [order] = await tx.select().from(orders).where(eq(orders.id, id)).limit(1).for('update');
    if (!order) return { kind: 'not_found' };

    const [pickup] = await tx
      .select()
      .from(pickupVerifications)
      .where(eq(pickupVerifications.orderId, id))
      .limit(1)
      .for('update');

    if (!pickup) {
      return { kind: 'conflict', code: 'PICKUP_CODE_NOT_ISSUED', message: 'Kode pengambilan belum diterbitkan.' };
    }

    const now = new Date();

    // Re-completing is idempotent: return the previous result without a new handover.
    if (order.orderStatus === 'completed' && pickup.usedAt) {
      return { kind: 'ok', completedAt: pickup.usedAt };
    }

    if (pickup.lockedUntil && pickup.lockedUntil > now) {
      return {
        kind: 'locked',
        retryAfter: Math.max(1, Math.ceil((pickup.lockedUntil.getTime() - now.getTime()) / 1000)),
      };
    }

    if (order.requiresReview || order.paymentStatus === 'refunded' || order.paymentStatus === 'disputed') {
      return { kind: 'conflict', code: 'PICKUP_BLOCKED', message: 'Pesanan diblokir untuk serah terima.' };
    }
    if (order.paymentStatus !== 'paid') {
      return { kind: 'conflict', code: 'PAYMENT_NOT_PAID', message: 'Pembayaran belum lunas.' };
    }
    if (order.orderStatus !== 'ready') {
      return { kind: 'conflict', code: 'ORDER_NOT_READY', message: 'Pesanan belum siap diserahkan.' };
    }

    // Reset a stale failure window so old mistakes do not count forever.
    const windowStarted = pickup.attemptWindowStartedAt;
    const windowStale = !windowStarted || now.getTime() - windowStarted.getTime() > ATTEMPT_WINDOW_MS;
    const failedAttempts = windowStale ? 0 : pickup.failedAttempts;

    if (!pickupCodeMatches(id, pickup_code, pickup.codeHmac)) {
      const nextAttempts = failedAttempts + 1;

      if (nextAttempts >= MAX_CODE_ATTEMPTS) {
        await tx
          .update(pickupVerifications)
          .set({
            failedAttempts: nextAttempts,
            attemptWindowStartedAt: windowStale ? now : windowStarted,
            lockedUntil: new Date(now.getTime() + LOCK_MS),
            updatedAt: now,
          })
          .where(eq(pickupVerifications.orderId, id));
      } else {
        await tx
          .update(pickupVerifications)
          .set({
            failedAttempts: nextAttempts,
            attemptWindowStartedAt: windowStale ? now : windowStarted,
            updatedAt: now,
          })
          .where(eq(pickupVerifications.orderId, id));
      }

      await tx.insert(auditLogs).values({
        actorUserId: req.user!.id,
        source: 'admin',
        action: 'order.complete_failed',
        entityType: 'order',
        entityId: id,
        orderId: id,
        requestId: requestId(req),
        changesRedacted: { attempts: nextAttempts },
      });

      if (nextAttempts >= MAX_CODE_ATTEMPTS) {
        return { kind: 'locked', retryAfter: Math.ceil(LOCK_MS / 1000) };
      }
      return { kind: 'wrong_code', attemptsLeft: MAX_CODE_ATTEMPTS - nextAttempts };
    }

    await tx
      .update(orders)
      .set({
        orderStatus: 'completed',
        completedAt: now,
        completedBy: req.user!.id,
        updatedAt: now,
      })
      .where(eq(orders.id, id));

    await tx
      .update(pickupVerifications)
      .set({
        usedAt: now,
        verifiedBy: req.user!.id,
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where(eq(pickupVerifications.orderId, id));

    await recordStatusHistory(
      {
        orderId: id,
        statusType: 'order',
        fromValue: order.orderStatus,
        toValue: 'completed',
        actorUserId: req.user!.id,
        source: 'admin',
        requestId: requestId(req),
      },
      tx,
    );

    await tx.insert(auditLogs).values({
      actorUserId: req.user!.id,
      source: 'admin',
      action: 'order.complete',
      entityType: 'order',
      entityId: id,
      orderId: id,
      requestId: requestId(req),
      changesRedacted: { order_status: 'completed' },
    });

    return { kind: 'ok', completedAt: now };
  });

  if (outcome.kind === 'not_found') {
    return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');
  }
  if (outcome.kind === 'conflict') {
    return fail(res, 409, outcome.code, outcome.message);
  }
  if (outcome.kind === 'locked') {
    res.setHeader('Retry-After', outcome.retryAfter);
    return fail(res, 429, 'PICKUP_CODE_LOCKED', 'Terlalu banyak percobaan. Coba lagi nanti.');
  }
  if (outcome.kind === 'wrong_code') {
    return res.status(422).json({
      error: {
        code: 'INVALID_PICKUP_CODE',
        message: 'Kode pengambilan tidak cocok.',
        attempts_left: outcome.attemptsLeft,
      },
    });
  }

  const [finalOrder] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);

  return res.status(200).json({
    data: {
      id,
      order_status: finalOrder!.orderStatus,
      payment_status: finalOrder!.paymentStatus,
      completed_at: finalOrder!.completedAt,
    },
    message: 'Kode valid. Serah terima pesanan berhasil dikonfirmasi.',
  });
};

/** Admin-triggered provider sync for reconciliation. */
export const adminSyncPayment = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const [order] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const [attempt] = await db
    .select()
    .from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, id))
    .orderBy(desc(paymentAttempts.createdAt))
    .limit(1);

  if (!attempt) return fail(res, 404, 'PAYMENT_NOT_FOUND', 'Belum ada pembayaran untuk pesanan ini.');

  const status = await getTransactionStatus(attempt.providerOrderId);
  if (!status) {
    return fail(res, 502, 'PROVIDER_UNAVAILABLE', 'Status pembayaran belum dapat diperiksa.');
  }

  await db
    .update(paymentAttempts)
    .set({
      providerStatus: status.transactionStatus,
      fraudStatus: status.fraudStatus,
      lastSyncedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(paymentAttempts.id, attempt.id));

  await db.insert(auditLogs).values({
    actorUserId: req.user!.id,
    source: 'admin',
    action: 'order.payment.sync',
    entityType: 'order',
    entityId: id,
    orderId: id,
    requestId: requestId(req),
    changesRedacted: { provider_status: status.transactionStatus },
  });

  return res.status(200).json({
    data: {
      order_id: id,
      payment_status: order.paymentStatus,
      provider_status: status.transactionStatus,
      fraud_status: status.fraudStatus,
    },
  });
};
