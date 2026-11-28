import { Router } from 'express';
import authRouter from './routes/auth.routes';
import uploadRouter from './routes/upload.routes';

const mainRouter = Router();

mainRouter.use('/auth', authRouter);
mainRouter.use('/admin/upload', uploadRouter);

export default mainRouter;
