import { Router } from 'express';
import adminOrderRouter from './routes/admin-order.routes';
import authRouter from './routes/auth.routes';
import bannerRouter from './routes/banner.routes';
import faqRouter from './routes/faq.routes';
import menuRouter from './routes/menu.routes';
import orderRouter from './routes/order.routes';
import ratingRouter from './routes/rating.routes';
import storyRouter from './routes/story.routes';
import testimonialRouter from './routes/testimonial.routes';
import uploadRouter from './routes/upload.routes';

const mainRouter = Router();

mainRouter.use('/auth', authRouter);
mainRouter.use('/admin/uploads', uploadRouter);
mainRouter.use('/admin', adminOrderRouter);
mainRouter.use('/', bannerRouter);
mainRouter.use('/', faqRouter);
mainRouter.use('/', storyRouter);
mainRouter.use('/', menuRouter);
mainRouter.use('/', orderRouter);
mainRouter.use('/', ratingRouter);
mainRouter.use('/', testimonialRouter);

export default mainRouter;
