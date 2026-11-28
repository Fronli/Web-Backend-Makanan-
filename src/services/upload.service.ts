import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const uploadRootDir = path.resolve(process.env.UPLOAD_DIR || 'uploads');

export function buildUploadUrl(storageKey: string): string {
  const baseUrl = (process.env.PUBLIC_UPLOAD_BASE_URL ?? '').replace(/\/+$/, '');
  return baseUrl ? `${baseUrl}/${storageKey}` : `/uploads/${storageKey}`;
}

// Re-encodes into WebP, strips metadata, and caps the size. Returns null if the bytes are not a decodable image.
export async function processImage(input: Buffer) {
  try {
    const buffer = await new Bun.Image(input, { autoOrient: true, maxPixels: 40_000_000 })
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .buffer();
    const { width, height } = await new Bun.Image(buffer).metadata();
    return { buffer, width, height };
  } catch {
    return null;
  }
}

export async function saveUploadFile(purpose: string, content: Buffer): Promise<string> {
  const storageKey = `${purpose}/${randomUUID()}.webp`;
  const absolutePath = path.resolve(uploadRootDir, storageKey);

  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, { flag: 'wx' });

  return storageKey;
}

export async function removeUploadFile(storageKey: string): Promise<void> {
  try {
    await unlink(path.resolve(uploadRootDir, storageKey));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
