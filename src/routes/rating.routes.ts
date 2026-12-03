import { Router } from 'express';
import {
  createRating,
  deleteRating,
  listPublicRatings,
  listRatings,
  updateRating,
} from '../controllers/rating.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const ratingRouter = Router();
const adminOnly = [requireAuth, requireAdmin];

// Publik: hanya ulasan yang sudah published.
ratingRouter.get('/ratings', listPublicRatings);

// CRUD ulasan sepenuhnya dikelola admin; pelanggan tidak punya endpoint create/ubah/hapus.
ratingRouter.get('/admin/ratings', adminOnly, listRatings);
ratingRouter.post('/admin/ratings', adminOnly, createRating);
ratingRouter.patch('/admin/ratings/:id', adminOnly, updateRating);
ratingRouter.delete('/admin/ratings/:id', adminOnly, deleteRating);

export default ratingRouter;
