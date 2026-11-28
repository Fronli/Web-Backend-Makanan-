import { Router } from 'express';
import {
  createMenu,
  deleteMenu,
  listMenus,
  listPublicMenus,
  updateMenu,
} from '../controllers/menu.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const menuRouter = Router();
const adminOnly = [requireAuth, requireAdmin];

menuRouter.get('/menus', listPublicMenus);

menuRouter.get('/admin/menus', adminOnly, listMenus);
menuRouter.post('/admin/menus', adminOnly, createMenu);
menuRouter.patch('/admin/menus/:id', adminOnly, updateMenu);
menuRouter.delete('/admin/menus/:id', adminOnly, deleteMenu);

export default menuRouter;
