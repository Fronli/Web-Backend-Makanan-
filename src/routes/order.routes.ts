import { Router } from 'express';
import {
  cancelOrder,
  createOrder,
  getOrder,
  listOrders,
  quoteOrder,
} from '../controllers/order.controller';
import { createPayment, syncPayment } from '../controllers/payment.controller';
import { getPickupCode } from '../controllers/pickup.controller';
import { handleMidtransNotification } from '../controllers/webhook.controller';
import { requireAuth, requireCustomer } from '../middleware/auth.middleware';

const orderRouter = Router();

// Midtrans posts here without a user session; the payload signature is the authentication.
orderRouter.post('/payments/midtrans/notifications', handleMidtransNotification);

// Everything below requires a logged-in customer; admins use the operational endpoints instead.
orderRouter.use('/orders', requireAuth, requireCustomer);

orderRouter.post('/orders/quote', quoteOrder);
orderRouter.post('/orders', createOrder);
orderRouter.get('/orders', listOrders);
orderRouter.get('/orders/:id', getOrder);
orderRouter.post('/orders/:id/cancel', cancelOrder);
orderRouter.get('/orders/:id/pickup-code', getPickupCode);
orderRouter.post('/orders/:id/payment', createPayment);
orderRouter.post('/orders/:id/payment/sync', syncPayment);

export default orderRouter;
