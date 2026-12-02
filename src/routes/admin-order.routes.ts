import { Router } from 'express';
import {
  adminSyncPayment,
  completeOrder,
  getAdminOrder,
  listAdminOrders,
  updateOrderStatus,
} from '../controllers/admin-order.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const adminOrderRouter = Router();

adminOrderRouter.use(requireAuth, requireAdmin);

adminOrderRouter.get('/orders', listAdminOrders);
adminOrderRouter.get('/orders/:id', getAdminOrder);
adminOrderRouter.patch('/orders/:id/status', updateOrderStatus);
adminOrderRouter.post('/orders/:id/complete', completeOrder);
adminOrderRouter.post('/orders/:id/payment/sync', adminSyncPayment);

export default adminOrderRouter;
