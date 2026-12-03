import { Router } from 'express';
import {
  createTestimonial,
  deleteTestimonial,
  listPublicTestimonials,
  listTestimonials,
  updateTestimonial,
} from '../controllers/testimonial.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const testimonialRouter = Router();
const adminOnly = [requireAuth, requireAdmin];

// Dipakai slider testimoni di homepage; hanya testimoni aktif.
testimonialRouter.get('/testimonials', listPublicTestimonials);

testimonialRouter.get('/admin/testimonials', adminOnly, listTestimonials);
testimonialRouter.post('/admin/testimonials', adminOnly, createTestimonial);
testimonialRouter.patch('/admin/testimonials/:id', adminOnly, updateTestimonial);
testimonialRouter.delete('/admin/testimonials/:id', adminOnly, deleteTestimonial);

export default testimonialRouter;
