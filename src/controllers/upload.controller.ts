import { and, eq, isNull } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { banners, menus, stories, uploads } from '../db/schema';
import {
  buildUploadUrl,
  processImage,
  removeUploadFile,
  saveUploadFile,
} from '../services/upload.service';
import { isUuid } from '../utils/validation.util';

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PURPOSES = ['banner', 'story', 'menu'];

export const uploadImage = async (req: Request, res: Response) => {
  const file = req.file;
  const purpose = req.body?.purpose;

  if (!file) {
    return res.status(400).json({ success: false, message: 'File gambar wajib disertakan pada field "file".' });
  }
  if (typeof purpose !== 'string' || !PURPOSES.includes(purpose)) {
    return res.status(400).json({ success: false, message: `Purpose wajib diisi: ${PURPOSES.join(', ')}.` });
  }

  // Trust the file contents, not the extension or the client-provided Content-Type.
  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !ALLOWED_MIME_TYPES.includes(detected.mime)) {
    return res.status(415).json({
      success: false,
      message: 'Format file tidak didukung. Hanya menerima JPEG, PNG, atau WebP.',
    });
  }

  const processed = await processImage(file.buffer);
  if (!processed) {
    return res.status(415).json({ success: false, message: 'File gambar rusak atau tidak dapat diproses.' });
  }

  const storageKey = await saveUploadFile(purpose, processed.buffer);

  try {
    const [upload] = await db
      .insert(uploads)
      .values({
        purpose: purpose as 'banner' | 'story' | 'menu',
        storageKey,
        mimeType: 'image/webp',
        sizeBytes: processed.buffer.byteLength,
        width: processed.width,
        height: processed.height,
        createdBy: req.user!.id,
      })
      .returning();

    return res.status(201).json({
      success: true,
      message: 'Gambar berhasil diunggah.',
      data: {
        id: upload!.id,
        url: buildUploadUrl(storageKey),
        mime_type: upload!.mimeType,
        size_bytes: upload!.sizeBytes,
        width: upload!.width,
        height: upload!.height,
      },
    });
  } catch (error) {
    // Do not leave an orphan file when the row cannot be stored.
    await removeUploadFile(storageKey).catch(() => {});
    throw error;
  }
};

export const deleteUpload = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');

  const [upload] = isUuid(id)
    ? await db
        .select()
        .from(uploads)
        .where(and(eq(uploads.id, id), isNull(uploads.deletedAt)))
        .limit(1)
    : [];

  if (!upload) {
    return res.status(404).json({ success: false, message: 'Upload tidak ditemukan.' });
  }

  // Soft-deleted content still counts as a reference, so the file is never orphaned.
  const referenceChecks = await Promise.all([
    db.select({ id: banners.id }).from(banners).where(eq(banners.imageId, id)).limit(1),
    db.select({ id: stories.id }).from(stories).where(eq(stories.imageId, id)).limit(1),
    db.select({ id: menus.id }).from(menus).where(eq(menus.imageId, id)).limit(1),
  ]);

  if (referenceChecks.some((rows) => rows.length > 0)) {
    return res.status(409).json({
      success: false,
      message: 'Gambar masih digunakan oleh konten lain dan tidak dapat dihapus.',
    });
  }

  await db
    .update(uploads)
    .set({ deletedAt: new Date(), deletedBy: req.user!.id, updatedBy: req.user!.id })
    .where(eq(uploads.id, id));

  await removeUploadFile(upload.storageKey).catch((error) => {
    console.error('[UploadController] Gagal menghapus file upload:', error);
  });

  return res.status(204).send();
};
