import { Router } from 'express';
import {
  createRating,
  listPublicRatings,
  listRatings,
  moderateRating,
} from '../controllers/rating.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const ratingRouter = Router();

ratingRouter.get('/ratings', listPublicRatings);

// Customer action: ownership comes from the session, not the body.
ratingRouter.post('/orders/:id/rating', requireAuth, createRating);

ratingRouter.get('/admin/ratings', requireAuth, requireAdmin, listRatings);
ratingRouter.patch('/admin/ratings/:id', requireAuth, requireAdmin, moderateRating);

export default ratingRouter;
