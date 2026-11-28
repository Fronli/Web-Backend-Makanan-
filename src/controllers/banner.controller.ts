import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, getTableColumns, ilike, isNull, or } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { auditLogs, banners, uploads } from '../db/schema';
import { buildUploadUrl } from '../services/upload.service';
import { isUuid } from '../utils/validation.util';

const FIELDS = [
  'title',
  'subtitle',
  'image_id',
  'image_alt',
  'button_label',
  'button_url',
  'sort_order',
  'is_active',
];

const bannerWithImage = {
  ...getTableColumns(banners),
  storageKey: uploads.storageKey,
};

function toResponse(row: typeof banners.$inferSelect, storageKey: string) {
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    image_id: row.imageId,
    image: { id: row.imageId, url: buildUploadUrl(storageKey), alt: row.imageAlt },
    button_label: row.buttonLabel,
    button_url: row.buttonUrl,
    sort_order: row.sortOrder,
    is_active: row.isActive,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

// Only internal paths and https URLs may be stored, so javascript: or //evil.com never reaches the frontend.
function isSafeButtonUrl(url: string) {
  if (url.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(url) || url.startsWith('//')) return false;
  if (url.startsWith('/')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function invalid(res: Response, message: string) {
  return res.status(422).json({ success: false, message });
}

function logAudit(
  actorUserId: string,
  action: string,
  entityId: string,
  changes: Record<string, unknown>,
) {
  return db.insert(auditLogs).values({
    actorUserId,
    source: 'admin',
    action,
    entityType: 'banner',
    entityId,
    requestId: randomUUID(),
    changesRedacted: changes,
  });
}

function pagination(query: Request['query']) {
  const page = Math.max(1, Number(query.page) || 1);
  const perPage = Math.min(100, Math.max(1, Number(query.per_page) || 20));
  return { page, perPage, offset: (page - 1) * perPage };
}

function listMeta(page: number, perPage: number, total: number) {
  return { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) };
}

function searchFilter(q: unknown) {
  if (typeof q !== 'string' || !q.trim()) return undefined;
  const pattern = `%${q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
  return or(
    ilike(banners.title, pattern),
    ilike(banners.subtitle, pattern),
    ilike(banners.imageAlt, pattern),
  );
}

export const listPublicBanners = async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req.query);

  const where = and(
    eq(banners.isActive, true),
    isNull(banners.deletedAt),
    searchFilter(req.query.q),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select(bannerWithImage)
      .from(banners)
      .innerJoin(uploads, eq(banners.imageId, uploads.id))
      .where(where)
      .orderBy(asc(banners.sortOrder), asc(banners.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(banners).where(where),
  ]);

  return res.status(200).json({
    success: true,
    data: rows.map((row) => toResponse(row, row.storageKey)),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const listBanners = async (req: Request, res: Response) => {
  const { is_active } = req.query;
  if (is_active !== undefined && is_active !== 'true' && is_active !== 'false') {
    return invalid(res, 'is_active harus bernilai true atau false.');
  }

  const { page, perPage, offset } = pagination(req.query);
  const where = and(
    isNull(banners.deletedAt),
    is_active === 'true' ? eq(banners.isActive, true) : undefined,
    is_active === 'false' ? eq(banners.isActive, false) : undefined,
    searchFilter(req.query.q),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select(bannerWithImage)
      .from(banners)
      .innerJoin(uploads, eq(banners.imageId, uploads.id))
      .where(where)
      .orderBy(asc(banners.sortOrder), asc(banners.createdAt), asc(banners.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(banners).where(where),
  ]);

  return res.status(200).json({
    success: true,
    data: rows.map((row) => toResponse(row, row.storageKey)),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const getBanner = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');

  const [row] = isUuid(id)
    ? await db
        .select(bannerWithImage)
        .from(banners)
        .innerJoin(uploads, eq(banners.imageId, uploads.id))
        .where(and(eq(banners.id, id), isNull(banners.deletedAt)))
        .limit(1)
    : [];

  if (!row) {
    return res.status(404).json({ success: false, message: 'Banner tidak ditemukan.' });
  }

  return res.status(200).json({ success: true, data: toResponse(row, row.storageKey) });
};

export const createBanner = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const { title, subtitle, image_id, image_alt, button_label, button_url, sort_order, is_active } =
    body;

  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) return invalid(res, `Properti tidak dikenal: ${unknownFields.join(', ')}.`);

  if (typeof title !== 'string' || !title.trim()) return invalid(res, 'Judul wajib diisi.');
  if (title.trim().length > 150) return invalid(res, 'Judul maksimal 150 karakter.');
  if (!isUuid(image_id)) return invalid(res, 'image_id wajib berupa UUID yang valid.');
  if (typeof image_alt !== 'string' || !image_alt.trim()) {
    return invalid(res, 'Teks alternatif gambar wajib diisi.');
  }
  if (image_alt.trim().length > 200) {
    return invalid(res, 'Teks alternatif gambar maksimal 200 karakter.');
  }
  if (subtitle != null && (typeof subtitle !== 'string' || subtitle.trim().length > 500)) {
    return invalid(res, 'Subjudul maksimal 500 karakter.');
  }
  if (button_label != null && (typeof button_label !== 'string' || button_label.trim().length > 100)) {
    return invalid(res, 'Label tombol maksimal 100 karakter.');
  }
  if (button_url != null && (typeof button_url !== 'string' || !isSafeButtonUrl(button_url.trim()))) {
    return invalid(res, 'URL tombol hanya boleh berupa path internal atau alamat https://.');
  }
  if (sort_order != null && (!Number.isInteger(sort_order) || sort_order < 0)) {
    return invalid(res, 'sort_order harus berupa bilangan bulat minimal 0.');
  }
  if (is_active != null && typeof is_active !== 'boolean') {
    return invalid(res, 'is_active harus berupa boolean.');
  }

  // Empty strings become NULL, then both button fields must agree.
  const label = button_label?.trim() || null;
  const url = button_url?.trim() || null;
  if ((label === null) !== (url === null)) {
    return invalid(res, 'button_label dan button_url harus sama-sama terisi atau sama-sama kosong.');
  }

  const [image] = await db
    .select({ storageKey: uploads.storageKey })
    .from(uploads)
    .where(and(eq(uploads.id, image_id), isNull(uploads.deletedAt)))
    .limit(1);

  if (!image) return invalid(res, 'Gambar tidak ditemukan. Unggah gambar terlebih dahulu.');

  const [banner] = await db
    .insert(banners)
    .values({
      title: title.trim(),
      subtitle: subtitle?.trim() || null,
      imageId: image_id,
      imageAlt: image_alt.trim(),
      buttonLabel: label,
      buttonUrl: url,
      sortOrder: sort_order ?? 0,
      isActive: is_active ?? false,
      createdBy: req.user!.id,
    })
    .returning();

  await logAudit(req.user!.id, 'banner.create', banner!.id, { after: banner });

  return res.status(201).json({
    success: true,
    message: 'Banner berhasil disimpan',
    data: toResponse(banner!, image.storageKey),
  });
};

export const updateBanner = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const body = req.body ?? {};

  const [current] = isUuid(id)
    ? await db
        .select(bannerWithImage)
        .from(banners)
        .innerJoin(uploads, eq(banners.imageId, uploads.id))
        .where(and(eq(banners.id, id), isNull(banners.deletedAt)))
        .limit(1)
    : [];

  if (!current) {
    return res.status(404).json({ success: false, message: 'Banner tidak ditemukan.' });
  }

  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) return invalid(res, `Properti tidak dikenal: ${unknownFields.join(', ')}.`);
  if (Object.keys(body).length === 0) return invalid(res, 'Tidak ada field yang diubah.');

  const { title, subtitle, image_id, image_alt, button_label, button_url, sort_order, is_active } =
    body;

  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) return invalid(res, 'Judul wajib diisi.');
    if (title.trim().length > 150) return invalid(res, 'Judul maksimal 150 karakter.');
  }
  if (subtitle != null && (typeof subtitle !== 'string' || subtitle.trim().length > 500)) {
    return invalid(res, 'Subjudul maksimal 500 karakter.');
  }
  if (image_id !== undefined && !isUuid(image_id)) {
    return invalid(res, 'image_id wajib berupa UUID yang valid.');
  }
  if (image_alt !== undefined) {
    if (typeof image_alt !== 'string' || !image_alt.trim()) {
      return invalid(res, 'Teks alternatif gambar wajib diisi.');
    }
    if (image_alt.trim().length > 200) {
      return invalid(res, 'Teks alternatif gambar maksimal 200 karakter.');
    }
  }
  if (button_label != null && (typeof button_label !== 'string' || button_label.trim().length > 100)) {
    return invalid(res, 'Label tombol maksimal 100 karakter.');
  }
  if (button_url != null && (typeof button_url !== 'string' || !isSafeButtonUrl(button_url.trim()))) {
    return invalid(res, 'URL tombol hanya boleh berupa path internal atau alamat https://.');
  }
  if (sort_order !== undefined && (!Number.isInteger(sort_order) || sort_order < 0)) {
    return invalid(res, 'sort_order harus berupa bilangan bulat minimal 0.');
  }
  if (is_active !== undefined && typeof is_active !== 'boolean') {
    return invalid(res, 'is_active harus berupa boolean.');
  }

  // Validate the button pair against the merged result, not just the submitted fields.
  const label = button_label === undefined ? current.buttonLabel : button_label?.trim() || null;
  const url = button_url === undefined ? current.buttonUrl : button_url?.trim() || null;
  if ((label === null) !== (url === null)) {
    return invalid(res, 'button_label dan button_url harus sama-sama terisi atau sama-sama kosong.');
  }

  let storageKey = current.storageKey;
  if (image_id !== undefined && image_id !== current.imageId) {
    const [image] = await db
      .select({ storageKey: uploads.storageKey })
      .from(uploads)
      .where(and(eq(uploads.id, image_id), isNull(uploads.deletedAt)))
      .limit(1);

    if (!image) return invalid(res, 'Gambar tidak ditemukan. Unggah gambar terlebih dahulu.');
    storageKey = image.storageKey;
  }

  const [updated] = await db
    .update(banners)
    .set({
      ...(title !== undefined ? { title: title.trim() } : {}),
      ...(subtitle !== undefined ? { subtitle: subtitle?.trim() || null } : {}),
      ...(image_id !== undefined ? { imageId: image_id } : {}),
      ...(image_alt !== undefined ? { imageAlt: image_alt.trim() } : {}),
      buttonLabel: label,
      buttonUrl: url,
      ...(sort_order !== undefined ? { sortOrder: sort_order } : {}),
      ...(is_active !== undefined ? { isActive: is_active } : {}),
      updatedBy: req.user!.id,
      updatedAt: new Date(),
    })
    .where(eq(banners.id, id))
    .returning();

  await logAudit(req.user!.id, 'banner.update', id, { after: updated });

  return res.status(200).json({
    success: true,
    message: 'Data berhasil disimpan',
    data: toResponse(updated!, storageKey),
  });
};

export const deleteBanner = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const now = new Date();

  const [deleted] = isUuid(id)
    ? await db
        .update(banners)
        .set({ deletedAt: now, deletedBy: req.user!.id, updatedBy: req.user!.id, updatedAt: now })
        .where(and(eq(banners.id, id), isNull(banners.deletedAt)))
        .returning({ id: banners.id, title: banners.title })
    : [];

  if (!deleted) {
    return res.status(404).json({ success: false, message: 'Banner tidak ditemukan.' });
  }

  await logAudit(req.user!.id, 'banner.delete', id, { before: deleted });

  return res.status(204).send();
};
