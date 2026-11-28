import { Request, Response } from "express";
import path from "path";
import { mkdir } from "fs/promises";

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const UPLOAD_BASE_DIR = path.resolve('../uploads/images');

export const uploadImage = async (req: Request, res: Response)=>{
    try{
        if (!req.file) {
        res.status(400).json({ message: 'File gambar wajib disertakan.' });
        return;
        }

        let format: string;
        try {
        const meta = await new Bun.Image(req.file.buffer).metadata();
        format = meta.format;
        } catch {
        res.status(415).json({ message: 'File bukan gambar yang valid.' });
        return;
        }

        if (!ALLOWED_MIME_TYPES.has(format)) {
        res.status(415).json({
            message: 'Format file tidak didukung. Hanya menerima JPEG, PNG, atau WebP.',
        });
        return;
        }

        const targetDir = path.join(UPLOAD_BASE_DIR, 'images');
        await mkdir(targetDir, { recursive: true });

        const fileName = `${crypto.randomUUID()}.webp`;
        const absoluteFilePath = path.join(targetDir, fileName);
        const relativePath = `images/${fileName}`;

        await new Bun.Image(req.file.buffer, { autoOrient: true })
        .resize(1280, undefined, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .write(absoluteFilePath);

        res.status(201).json({
        message: 'Gambar berhasil diunggah.',
        data: {
            path: relativePath,
            url: `/uploads/${relativePath}`,
        },
        });
    }
    catch(error){
        console.error('[UploadController] Error:', error);
        res.status(500).json({ message: 'Terjadi kesalahan internal saat menyimpan gambar.' });
    }
};