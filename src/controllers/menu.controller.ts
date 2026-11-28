import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, getTableColumns, ilike, isNull, or } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { auditLogs, menus, uploads } from '../db/schema';
import { buildUploadUrl } from '../services/upload.service';
import { isUuid } from '../utils/validation.util';

const FIELDS = [
  'name',
  'description',
  'category',
  'price',
  'image_id',
  'image_alt',
  'is_available',
  'is_active',
  'sort_order',
];

const CATEGORIES = ['makanan', 'minuman'];

const menuWithImage = {
  ...getTableColumns(menus),
  storageKey: uploads.storageKey,
};

function invalid(res: Response, fields: Record<string, string[]>) {
  return res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields },
  });
}

function notFound(res: Response) {
  return res.status(404).json({
    error: { code: 'MENU_NOT_FOUND', message: 'Menu tidak ditemukan.' },
  });
}

function toResponse(row: typeof menus.$inferSelect, storageKey: string) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    price: row.price,
    image_id: row.imageId,
    image: { id: row.imageId, url: buildUploadUrl(storageKey), alt: row.imageAlt },
    is_available: row.isAvailable,
    is_active: row.isActive,
    sort_order: row.sortOrder,
    updated_at: row.updatedAt,
  };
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
  return or(ilike(menus.name, pattern), ilike(menus.description, pattern));
}

// Accepts the documented `true`/`false` strings and reports anything else as a field error.
function booleanFilter(value: unknown, name: string) {
  if (value === undefined) return { ok: true as const, value: undefined };
  if (value === 'true') return { ok: true as const, value: true };
  if (value === 'false') return { ok: true as const, value: false };
  return { ok: false as const, error: `${name} harus bernilai true atau false.` };
}

async function logAudit(
  actorUserId: string,
  action: string,
  entityId: string,
  changes: Record<string, unknown>,
) {
  await db.insert(auditLogs).values({
    actorUserId,
    source: 'admin',
    action,
    entityType: 'menu',
    entityId,
    requestId: randomUUID(),
    changesRedacted: changes,
  });
}

export const listPublicMenus = async (req: Request, res: Response) => {
  const fields: Record<string, string[]> = {};

  const { category } = req.query;
  if (category !== undefined && !CATEGORIES.includes(String(category))) {
    fields.category = ['category harus bernilai makanan atau minuman.'];
  }

  const available = booleanFilter(req.query.is_available, 'is_available');
  if (!available.ok) fields.is_available = [available.error];

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const { page, perPage, offset } = pagination(req.query);
  const where = and(
    eq(menus.isActive, true),
    isNull(menus.deletedAt),
    category !== undefined ? eq(menus.category, String(category) as 'makanan' | 'minuman') : undefined,
    available.value !== undefined ? eq(menus.isAvailable, available.value) : undefined,
    searchFilter(req.query.q),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select(menuWithImage)
      .from(menus)
      .innerJoin(uploads, eq(menus.imageId, uploads.id))
      .where(where)
      .orderBy(asc(menus.sortOrder), asc(menus.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(menus).where(where),
  ]);

  return res.status(200).json({
    data: rows.map((row) => toResponse(row, row.storageKey)),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const listMenus = async (req: Request, res: Response) => {
  const fields: Record<string, string[]> = {};

  const { category, is_active } = req.query;
  if (category !== undefined && !CATEGORIES.includes(String(category))) {
    fields.category = ['category harus bernilai makanan atau minuman.'];
  }

  const available = booleanFilter(req.query.is_available, 'is_available');
  if (!available.ok) fields.is_available = [available.error];

  const active = booleanFilter(is_active, 'is_active');
  if (!active.ok) fields.is_active = [active.error];

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const { page, perPage, offset } = pagination(req.query);
  const where = and(
    isNull(menus.deletedAt),
    category !== undefined ? eq(menus.category, String(category) as 'makanan' | 'minuman') : undefined,
    available.value !== undefined ? eq(menus.isAvailable, available.value) : undefined,
    active.value !== undefined ? eq(menus.isActive, active.value) : undefined,
    searchFilter(req.query.q),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select(menuWithImage)
      .from(menus)
      .innerJoin(uploads, eq(menus.imageId, uploads.id))
      .where(where)
      .orderBy(asc(menus.sortOrder), asc(menus.createdAt), asc(menus.id))
      .limit(perPage)
      .offset(offset),
    db.select({ count: count() }).from(menus).where(where),
  ]);

  return res.status(200).json({
    data: rows.map((row) => toResponse(row, row.storageKey)),
    meta: listMeta(page, perPage, total?.count ?? 0),
  });
};

export const createMenu = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const { name, description, category, price, image_id, image_alt, is_available, is_active, sort_order } =
    body;

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];

  if (typeof name !== 'string' || !name.trim()) {
    fields.name = ['Nama menu wajib diisi.'];
  } else if (name.trim().length > 150) {
    fields.name = ['Nama menu maksimal 150 karakter.'];
  }
  if (description != null && (typeof description !== 'string' || description.trim().length > 2000)) {
    fields.description = ['Deskripsi maksimal 2000 karakter.'];
  }
  if (typeof category !== 'string' || !CATEGORIES.includes(category)) {
    fields.category = ["Kategori harus 'makanan' atau 'minuman'."];
  }
  if (typeof price !== 'number' || !Number.isInteger(price) || price <= 0) {
    fields.price = ['Harga harus berupa angka bulat lebih besar dari 0.'];
  }
  if (!isUuid(image_id)) fields.image_id = ['image_id wajib berupa UUID yang valid.'];
  if (typeof image_alt !== 'string' || !image_alt.trim()) {
    fields.image_alt = ['Teks alternatif gambar wajib diisi.'];
  } else if (image_alt.trim().length > 200) {
    fields.image_alt = ['Teks alternatif gambar maksimal 200 karakter.'];
  }
  if (is_available != null && typeof is_available !== 'boolean') {
    fields.is_available = ['is_available harus berupa boolean.'];
  }
  if (is_active != null && typeof is_active !== 'boolean') {
    fields.is_active = ['is_active harus berupa boolean.'];
  }
  if (sort_order != null && (!Number.isInteger(sort_order) || sort_order < 0)) {
    fields.sort_order = ['sort_order harus berupa bilangan bulat minimal 0.'];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const [image] = await db
    .select({ storageKey: uploads.storageKey })
    .from(uploads)
    .where(and(eq(uploads.id, image_id), isNull(uploads.deletedAt)))
    .limit(1);

  if (!image) {
    return invalid(res, { image_id: ['Gambar tidak ditemukan. Unggah gambar terlebih dahulu.'] });
  }

  const [menu] = await db
    .insert(menus)
    .values({
      name: name.trim(),
      description: description?.trim() || null,
      category,
      price,
      imageId: image_id,
      imageAlt: image_alt.trim(),
      isAvailable: is_available ?? true,
      isActive: is_active ?? false,
      sortOrder: sort_order ?? 0,
      createdBy: req.user!.id,
    })
    .returning();

  await logAudit(req.user!.id, 'menu.create', menu!.id, { after: toResponse(menu!, image.storageKey) });

  return res.status(201).json({
    data: toResponse(menu!, image.storageKey),
    message: 'Menu berhasil disimpan',
  });
};

export const updateMenu = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const body = req.body ?? {};

  const [current] = isUuid(id)
    ? await db
        .select(menuWithImage)
        .from(menus)
        .innerJoin(uploads, eq(menus.imageId, uploads.id))
        .where(and(eq(menus.id, id), isNull(menus.deletedAt)))
        .limit(1)
    : [];

  if (!current) return notFound(res);

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];
  if (Object.keys(body).length === 0) fields.body = ['Minimal kirim satu field untuk diubah.'];

  const { name, description, category, price, image_id, image_alt, is_available, is_active, sort_order } =
    body;

  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim()) {
      fields.name = ['Nama menu wajib diisi.'];
    } else if (name.trim().length > 150) {
      fields.name = ['Nama menu maksimal 150 karakter.'];
    }
  }
  if (description != null && (typeof description !== 'string' || description.trim().length > 2000)) {
    fields.description = ['Deskripsi maksimal 2000 karakter.'];
  }
  if (category !== undefined && (typeof category !== 'string' || !CATEGORIES.includes(category))) {
    fields.category = ["Kategori harus 'makanan' atau 'minuman'."];
  }
  if (price !== undefined && (typeof price !== 'number' || !Number.isInteger(price) || price <= 0)) {
    fields.price = ['Harga harus berupa angka bulat lebih besar dari 0.'];
  }
  if (image_id !== undefined && !isUuid(image_id)) {
    fields.image_id = ['image_id wajib berupa UUID yang valid.'];
  }
  if (image_alt !== undefined) {
    if (typeof image_alt !== 'string' || !image_alt.trim()) {
      fields.image_alt = ['Teks alternatif gambar wajib diisi.'];
    } else if (image_alt.trim().length > 200) {
      fields.image_alt = ['Teks alternatif gambar maksimal 200 karakter.'];
    }
  }
  if (is_available !== undefined && typeof is_available !== 'boolean') {
    fields.is_available = ['is_available harus berupa boolean.'];
  }
  if (is_active !== undefined && typeof is_active !== 'boolean') {
    fields.is_active = ['is_active harus berupa boolean.'];
  }
  if (sort_order !== undefined && (!Number.isInteger(sort_order) || sort_order < 0)) {
    fields.sort_order = ['sort_order harus berupa bilangan bulat minimal 0.'];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  let storageKey = current.storageKey;
  if (image_id !== undefined && image_id !== current.imageId) {
    const [image] = await db
      .select({ storageKey: uploads.storageKey })
      .from(uploads)
      .where(and(eq(uploads.id, image_id), isNull(uploads.deletedAt)))
      .limit(1);

    if (!image) {
      return invalid(res, { image_id: ['Gambar tidak ditemukan. Unggah gambar terlebih dahulu.'] });
    }
    storageKey = image.storageKey;
  }

  const [updated] = await db
    .update(menus)
    .set({
      ...(name !== undefined && { name: name.trim() }),
      ...(description !== undefined && { description: description?.trim() || null }),
      ...(category !== undefined && { category }),
      ...(price !== undefined && { price }),
      ...(image_id !== undefined && { imageId: image_id }),
      ...(image_alt !== undefined && { imageAlt: image_alt.trim() }),
      ...(is_available !== undefined && { isAvailable: is_available }),
      ...(is_active !== undefined && { isActive: is_active }),
      ...(sort_order !== undefined && { sortOrder: sort_order }),
      updatedBy: req.user!.id,
      updatedAt: new Date(),
    })
    .where(eq(menus.id, id))
    .returning();

  await logAudit(req.user!.id, 'menu.update', id, {
    before: toResponse(current, current.storageKey),
    after: toResponse(updated!, storageKey),
  });

  return res.status(200).json({
    data: toResponse(updated!, storageKey),
    message: 'Menu berhasil diperbarui',
  });
};

export const deleteMenu = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const now = new Date();

  const [deleted] = isUuid(id)
    ? await db
        .update(menus)
        .set({ deletedAt: now, deletedBy: req.user!.id, updatedBy: req.user!.id, updatedAt: now })
        .where(and(eq(menus.id, id), isNull(menus.deletedAt)))
        .returning()
    : [];

  if (!deleted) return notFound(res);

  await logAudit(req.user!.id, 'menu.delete', id, { before: deleted.name });

  return res.status(204).send();
};
