import { Router } from 'express';
import {
  createFaq,
  deleteFaq,
  listFaqs,
  listPublicFaqs,
  updateFaq,
} from '../controllers/faq.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const faqRouter = Router();
const adminOnly = [requireAuth, requireAdmin];

faqRouter.get('/faqs', listPublicFaqs);

faqRouter.get('/admin/faqs', adminOnly, listFaqs);
faqRouter.post('/admin/faqs', adminOnly, createFaq);
faqRouter.patch('/admin/faqs/:id', adminOnly, updateFaq);
faqRouter.delete('/admin/faqs/:id', adminOnly, deleteFaq);

export default faqRouter;
