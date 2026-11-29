import { eq } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { pickupVerifications } from '../db/schema';
import { findOwnedOrder } from '../services/order.service';
import { decryptPickupCode } from '../services/payment.service';
import { isUuid } from '../utils/validation.util';

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

export const getPickupCode = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  const order = await findOwnedOrder(id, req.user!.id);
  if (!order) return fail(res, 404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan.');

  if (order.orderStatus === 'completed') {
    return fail(res, 409, 'PICKUP_CODE_ALREADY_USED', 'Pesanan sudah diserahkan.');
  }
  if (order.paymentStatus !== 'paid') {
    return fail(res, 409, 'PAYMENT_NOT_PAID', 'Pembayaran belum lunas.');
  }
  if (order.requiresReview) {
    return fail(res, 409, 'PICKUP_BLOCKED', 'Pesanan sedang dalam peninjauan.');
  }

  const [pickup] = await db
    .select()
    .from(pickupVerifications)
    .where(eq(pickupVerifications.orderId, id))
    .limit(1);

  if (!pickup) {
    return fail(res, 409, 'PICKUP_CODE_NOT_ISSUED', 'Kode pengambilan belum diterbitkan.');
  }

  res.setHeader('Cache-Control', 'no-store');

  return res.status(200).json({
    data: {
      order_id: order.id,
      order_number: order.orderNumber,
      pickup_code: decryptPickupCode(pickup.codeCiphertext),
      order_status: order.orderStatus,
    },
  });
};
