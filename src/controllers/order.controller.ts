import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { orderItems, orders, paymentAttempts } from '../db/schema';
import {
  findOwnedOrder,
  nextOrderNumber,
  normalizePhone,
  PAYMENT_WINDOW_MS,
  priceCart,
  recordStatusHistory,
  type QuoteItem,
} from '../services/order.service';
import {
  findIdempotentReplay,
  getIdempotencyKey,
  hashPayload,
  storeIdempotentResult,
} from '../services/idempotency.service';
import { isUuid } from '../utils/validation.util';

type FieldErrors = Record<string, string[]>;

function invalid(res: Response, fields: FieldErrors) {
  return res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields },
  });
}

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function pagination(query: Request['query']) {
  const page = Math.max(1, Number(query.page) || 1);
  const perPage = Math.min(100, Math.max(1, Number(query.per_page) || 20));
  return { page, perPage, offset: (page - 1) * perPage };
}

function listMeta(page: number, perPage: number, total: number) {
  return { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) };
}

/** Validates the items array shared by quote and create. */
function parseItems(value: unknown): { ok: true; items: QuoteItem[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) {
    return { ok: false, error: 'items wajib berisi 1–50 item.' };
  }

  const items: QuoteItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'Setiap item harus berupa objek.' };
    const item = raw as Record<string, unknown>;

    if (!isUuid(item.menu_id)) return { ok: false, error: 'menu_id harus berupa UUID yang valid.' };
    if (
      typeof item.quantity !== 'number' ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 99
    ) {
      return { ok: false, error: 'quantity harus bilangan bulat 1–99.' };
    }
    if (item.notes != null && (typeof item.notes !== 'string' || item.notes.trim().length > 300)) {
      return { ok: false, error: 'Catatan item maksimal 300 karakter.' };
    }

    items.push({
      menu_id: item.menu_id,
      quantity: item.quantity,
      notes: typeof item.notes === 'string' ? item.notes.trim() || null : null,
    });
  }

  return { ok: true, items };
}

function serializeOrder(order: typeof orders.$inferSelect, items: (typeof orderItems.$inferSelect)[]) {
  return {
    id: order.id,
    order_number: order.orderNumber,
    order_status: order.orderStatus,
    payment_status: order.paymentStatus,
    currency: order.currency,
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
    customer_name: order.customerName,
    customer_phone: order.customerPhone,
    notes: order.notes,
    payment_expires_at: order.paymentExpiresAt,
    created_at: order.createdAt,
  };
}

/** Maps a pricing failure to the HTTP status the spec expects. */
function pricingFailure(res: Response, priced: Extract<Awaited<ReturnType<typeof priceCart>>, { ok: false }>) {
  const status =
    priced.code === 'MENU_NOT_FOUND' ? 404 : priced.code === 'DUPLICATE_MENU' ? 422 : 409;
  return fail(res, status, priced.code, priced.message);
}

export const quoteOrder = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const parsedItems = parseItems(body.items);
  if (!parsedItems.ok) return invalid(res, { items: [parsedItems.error] });

  const priced = await priceCart(parsedItems.items);
  if (!priced.ok) return pricingFailure(res, priced);

  return res.status(200).json({
    data: {
      items: priced.lines,
      subtotal: priced.subtotal,
      tax_amount: 0,
      service_fee: 0,
      total: priced.total,
      currency: 'IDR',
    },
  });
};

export const createOrder = async (req: Request, res: Response) => {
  const requestId = String(req.get('x-request-id') || crypto.randomUUID());
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { customer_name, customer_phone, notes } = body;

  // Replaying the same Idempotency-Key + body must return the original order.
  const idempotencyKey = getIdempotencyKey(req);
  if (idempotencyKey) {
    const replay = await findIdempotentReplay({
      userId: req.user!.id,
      scope: 'POST /orders',
      key: idempotencyKey,
      requestHash: hashPayload(body),
    });

    if (replay && 'conflict' in replay) {
      return res.status(409).json({
        error: {
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'Idempotency-Key sudah dipakai dengan payload berbeda.',
        },
      });
    }
    if (replay) return res.status(replay.responseStatus).json(replay.responseBody);
  }

  const fields: FieldErrors = {};
  const parsedItems = parseItems(body.items);
  if (!parsedItems.ok) fields.items = [parsedItems.error];

  if (typeof customer_name !== 'string' || !customer_name.trim()) {
    fields.customer_name = ['Nama pelanggan wajib diisi.'];
  } else if (customer_name.trim().length > 150) {
    fields.customer_name = ['Nama pelanggan maksimal 150 karakter.'];
  }

  const phone = normalizePhone(customer_phone);
  if (!phone) fields.customer_phone = ['Nomor telepon harus 8–15 digit, awalan + opsional.'];

  if (notes != null && (typeof notes !== 'string' || notes.trim().length > 1000)) {
    fields.notes = ['Catatan pesanan maksimal 1000 karakter.'];
  }

  if (Object.keys(fields).length > 0 || !parsedItems.ok) return invalid(res, fields);

  // Narrowed above: normalizePhone already rejected invalid values.
  const customerPhone = phone as string;

  const priced = await priceCart(parsedItems.items);
  if (!priced.ok) return pricingFailure(res, priced);

  const customerName = (customer_name as string).trim();
  const orderNotes = typeof notes === 'string' ? notes.trim() || null : null;
  const { lines, subtotal, total } = priced;
  const customerId = req.user!.id;

  const result = await db.transaction(async (tx) => {
    const orderNumber = await nextOrderNumber();
    const paymentExpiresAt = new Date(Date.now() + PAYMENT_WINDOW_MS);

    const newOrder: typeof orders.$inferInsert = {
      orderNumber,
      customerId,
      customerName,
      customerPhone,
      notes: orderNotes,
      subtotal,
      taxAmount: 0,
      serviceFee: 0,
      total,
      paymentExpiresAt,
    };

    const [order] = await tx.insert(orders).values(newOrder).returning();

    const items = await tx
      .insert(orderItems)
      .values(
        lines.map((line) => ({
          orderId: order!.id,
          menuId: line.menu_id,
          menuName: line.menu_name,
          unitPrice: line.unit_price,
          quantity: line.quantity,
          lineTotal: line.line_total,
          notes: line.notes,
        })),
      )
      .returning();

    await recordStatusHistory(
      {
        orderId: order!.id,
        statusType: 'order',
        fromValue: null,
        toValue: 'awaiting_payment',
        actorUserId: req.user!.id,
        source: 'client',
        requestId,
      },
      tx,
    );

    return { order: order!, items };
  });

  const responseBody = { data: serializeOrder(result.order, result.items) };

  if (idempotencyKey) {
    await storeIdempotentResult({
      userId: req.user!.id,
      scope: 'POST /orders',
      key: idempotencyKey,
      requestHash: hashPayload(body),
      responseStatus: 201,
      responseBody,
      orderId: result.order.id,
    });
  }

  return res.status(201).json(responseBody);
};

export const listOrders = async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req.query);
  const { order_status, payment_status } = req.query;

  const where = and(
    eq(orders.customerId, req.user!.id),
    order_status !== undefined
      ? eq(orders.orderStatus, String(order_status) as typeof orders.$inferSelect.orderStatus)
      : undefined,
    payment_status !== undefined
      ? eq(orders.paymentStatus, String(payment_status) as typeof orders.$inferSelect.paymentStatus)
      : undefined,
  );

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
      serializeOrder(
        order,
        items.filter((item) => item.orderId === order.id),
      ),
    ),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const getOrder = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const order = await findOwnedOrder(id, req.user!.id);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const [items, [attempt]] = await Promise.all([
    db.select().from(orderItems).where(eq(orderItems.orderId, id)),
    db
      .select()
      .from(paymentAttempts)
      .where(eq(paymentAttempts.orderId, id))
      .orderBy(desc(paymentAttempts.createdAt))
      .limit(1),
  ]);

  // A QR is only worth showing while the attempt is still payable.
  const canResume =
    attempt && attempt.isActive && attempt.paymentStatus === 'pending' && attempt.expiresAt > new Date();

  return res.status(200).json({
    data: {
      ...serializeOrder(order, items),
      payment: attempt
        ? {
            id: attempt.id,
            status: attempt.paymentStatus,
            qr_url: canResume ? attempt.qrUrl : null,
            expires_at: attempt.expiresAt,
            initialization_pending: attempt.initializationStatus === 'unknown',
          }
        : null,
    },
  });
};

export const cancelOrder = async (req: Request, res: Response) => {
  const requestId = String(req.get('x-request-id') || crypto.randomUUID());
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const order = await findOwnedOrder(id, req.user!.id);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  if (order.paymentStatus === 'paid' || order.orderStatus !== 'awaiting_payment') {
    return fail(res, 409, 'ORDER_ALREADY_PAID', 'Pesanan sudah dibayar dan tidak dapat dibatalkan.');
  }

  await db.transaction(async (tx) => {
    await tx
      .update(orders)
      .set({ orderStatus: 'cancelled', cancelledAt: new Date(), updatedAt: new Date() })
      .where(eq(orders.id, id));

    await tx
      .update(paymentAttempts)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(paymentAttempts.orderId, id), eq(paymentAttempts.isActive, true)));

    await recordStatusHistory(
      {
        orderId: id,
        statusType: 'order',
        fromValue: order.orderStatus,
        toValue: 'cancelled',
        actorUserId: req.user!.id,
        source: 'client',
        requestId,
      },
      tx,
    );
  });

  return res.status(200).json({
    data: { id, order_status: 'cancelled' },
    message: 'Pesanan berhasil dibatalkan',
  });
};
