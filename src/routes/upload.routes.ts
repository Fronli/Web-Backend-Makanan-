import { Router } from 'express';
import { deleteUpload, uploadImage } from '../controllers/upload.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';
import { uploadImageFile } from '../middleware/upload.middleware';

const uploadRouter = Router();

uploadRouter.use(requireAuth, requireAdmin);

uploadRouter.post('/', uploadImageFile, uploadImage);
uploadRouter.delete('/:id', deleteUpload);

export default uploadRouter;
