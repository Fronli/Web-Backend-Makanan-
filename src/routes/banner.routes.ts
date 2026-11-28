import { Router } from 'express';
import {
  createBanner,
  deleteBanner,
  getBanner,
  listBanners,
  listPublicBanners,
  updateBanner,
} from '../controllers/banner.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const bannerRouter = Router();
const adminOnly = [requireAuth, requireAdmin];

bannerRouter.get('/banners', listPublicBanners);

bannerRouter.get('/admin/banners', adminOnly, listBanners);
bannerRouter.get('/admin/banners/:id', adminOnly, getBanner);
bannerRouter.post('/admin/banners', adminOnly, createBanner);
bannerRouter.patch('/admin/banners/:id', adminOnly, updateBanner);
bannerRouter.delete('/admin/banners/:id', adminOnly, deleteBanner);

export default bannerRouter;
