import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/db';
import { menus, orderNumberSequence, orderStatusHistories, orders } from '../db/schema';

export const PAYMENT_WINDOW_MS = 30 * 60 * 1000;

export function normalizePhone(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const withPlus = trimmed.startsWith('+');
  const digits = withPlus ? trimmed.slice(1) : trimmed;
  if (!/^\d{8,15}$/.test(digits)) return null;
  return withPlus ? `+${digits}` : digits;
}

/**
 * Builds the daily order number from a sequence: ORD-YYYYMMDD-0001.
 * The business day follows Asia/Jakarta, so late-evening orders do not reset at UTC midnight.
 */
export async function nextOrderNumber(): Promise<string> {
  const result = await db.execute<{ value: string }>(sql`select nextval('order_number_seq') as value`);
  const sequence = Number(result.rows[0]?.value ?? 0);

  const jakarta = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const date = jakarta.toISOString().slice(0, 10).replace(/-/g, '');
  return `ORD-${date}-${String(sequence).padStart(4, '0')}`;
}

export function recordStatusHistory(
  values: {
    orderId: string;
    statusType: 'order' | 'payment' | 'review' | 'cancellation';
    fromValue: string | null;
    toValue: string;
    actorUserId?: string | null;
    source: 'client' | 'admin' | 'webhook' | 'worker';
    reason?: string | null;
    requestId: string;
  },
  executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
) {
  return executor.insert(orderStatusHistories).values({
    orderId: values.orderId,
    statusType: values.statusType,
    fromValue: values.fromValue,
    toValue: values.toValue,
    actorUserId: values.actorUserId ?? null,
    source: values.source,
    reason: values.reason ?? null,
    requestId: values.requestId,
  });
}

export type QuoteItem = { menu_id: string; quantity: number; notes?: string | null };

export type QuoteLine = {
  menu_id: string;
  menu_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  notes: string | null;
};

export type QuoteResult =
  | { ok: true; lines: QuoteLine[]; subtotal: number; total: number; orderId?: string }
  | { ok: false; code: string; message: string; fields?: Record<string, string[]> };

/**
 * Prices the cart from the database only. Client-sent prices/totals are never trusted.
 * Menus must be active and available at the time of the call.
 */
export async function priceCart(items: QuoteItem[]): Promise<QuoteResult> {
  const ids = [...new Set(items.map((item) => item.menu_id))];

  if (ids.length !== items.length) {
    return {
      ok: false,
      code: 'DUPLICATE_MENU',
      message: 'Menu tidak boleh duplikat. Gabungkan kuantitas di frontend.',
    };
  }

  const rows = await db
    .select({
      id: menus.id,
      name: menus.name,
      price: menus.price,
      isActive: menus.isActive,
      isAvailable: menus.isAvailable,
    })
    .from(menus)
    .where(and(inArray(menus.id, ids), isNull(menus.deletedAt)));

  const byId = new Map(rows.map((row) => [row.id, row]));

  const lines: QuoteLine[] = [];
  for (const item of items) {
    const menu = byId.get(item.menu_id);
    if (!menu) {
      return { ok: false, code: 'MENU_NOT_FOUND', message: 'Menu tidak ditemukan.' };
    }
    if (!menu.isActive) {
      return { ok: false, code: 'MENU_UNAVAILABLE', message: `Menu "${menu.name}" sedang tidak aktif.` };
    }
    if (!menu.isAvailable) {
      return { ok: false, code: 'MENU_UNAVAILABLE', message: `Menu "${menu.name}" sedang habis.` };
    }

    lines.push({
      menu_id: menu.id,
      menu_name: menu.name,
      unit_price: menu.price,
      quantity: item.quantity,
      line_total: menu.price * item.quantity,
      notes: item.notes ?? null,
    });
  }

  const subtotal = lines.reduce((sum, line) => sum + line.line_total, 0);

  return { ok: true, lines, subtotal, total: subtotal };
}

/** Rejects transitions that are not part of the MVP fulfilment flow. */
export const ALLOWED_ORDER_TRANSITIONS: Record<string, string[]> = {
  awaiting_payment: ['paid', 'cancelled', 'expired'],
  paid: ['preparing'],
  preparing: ['ready'],
  ready: ['completed'],
  completed: [],
  cancelled: [],
  expired: [],
};

/** Loads an order that belongs to the given customer, returning null for other people's orders. */
export async function findOwnedOrder(orderId: string, customerId: string) {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.customerId, customerId)))
    .limit(1);
  return order ?? null;
}
