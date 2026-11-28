import { Request, Response, NextFunction     } from "express";
import multer from "multer";

const MAX_FILE_SIZE = 5 * 1024 * 1024 // Max upload 5mb coy
const storage = multer.memoryStorage();

const upload = multer({
  storage: storage,
  limits: {
    fileSize: MAX_FILE_SIZE, 
  },
});

export const uploadSingleImage = (fieldName: string) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    upload.single(fieldName)(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({ message: 'Ukuran gambar maksimal 5 MB.' });
          return;
        }
        res.status(400).json({ message: `Gagal memproses upload: ${err.message}` });
        return;
      }

      if (err) {
        next(err);
        return;
      }

      next();
    });
  };
};