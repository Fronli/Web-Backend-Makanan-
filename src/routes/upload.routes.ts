import { Router } from "express";
import { uploadImage } from '../controllers/upload.controller'
import { requireAdmin } from "../middleware/auth.middleware";
import { uploadSingleImage } from "../middleware/upload.middleware";

const uploadRouter = Router();

uploadRouter.post("/image", requireAdmin, uploadSingleImage('image'), uploadImage);

export default uploadRouter;