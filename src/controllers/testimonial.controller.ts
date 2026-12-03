import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, getTableColumns, ilike, isNull, or, type SQL } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { auditLogs, testimonials } from '../db/schema';
import { isUuid } from '../utils/validation.util';

const FIELDS = ['display_name', 'origin', 'score', 'comment', 'sort_order', 'is_active'];
const MAX_COMMENT_LENGTH = 2000;

function invalid(res: Response, fields: Record<string, string[]>) {
  return res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields },
  });
}

function notFound(res: Response) {
  return res.status(404).json({
    error: { code: 'TESTIMONIAL_NOT_FOUND', message: 'Testimoni tidak ditemukan.' },
  });
}

function toResponse(row: typeof testimonials.$inferSelect) {
  return {
    id: row.id,
    display_name: row.displayName,
    origin: row.origin,
    score: row.score,
    comment: row.comment,
    sort_order: row.sortOrder,
    is_active: row.isActive,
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
  return or(
    ilike(testimonials.displayName, pattern),
    ilike(testimonials.origin, pattern),
    ilike(testimonials.comment, pattern),
  );
}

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
    entityType: 'testimonial',
    entityId,
    requestId: randomUUID(),
    changesRedacted: changes,
  });
}

/** Score disimpan numeric(2,1): 1–5 dengan maksimal satu angka desimal (4.6 valid). */
function parseScore(value: unknown): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: 'score harus berupa angka 1 sampai 5.' };
  }
  if (value < 1 || value > 5) {
    return { ok: false, error: 'score harus bernilai antara 1 dan 5.' };
  }
  if (Math.round(value * 10) !== value * 10) {
    return { ok: false, error: 'score maksimal satu angka desimal, contoh 4.5.' };
  }
  return { ok: true, value: Math.round(value * 10) / 10 };
}

export const listPublicTestimonials = async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req.query);

  const where = and(eq(testimonials.isActive, true), isNull(testimonials.deletedAt));

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(testimonials)
      .where(where)
      .orderBy(asc(testimonials.sortOrder), asc(testimonials.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(testimonials).where(where),
  ]);

  // `source` menandai bahwa ini testimoni manual admin, bukan ulasan pesanan pelanggan.
  return res.status(200).json({
    data: rows.map((row) => ({ ...toResponse(row), source: 'manual_testimonial' as const })),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const listTestimonials = async (req: Request, res: Response) => {
  const fields: Record<string, string[]> = {};

  const active = booleanFilter(req.query.is_active, 'is_active');
  if (!active.ok) fields.is_active = [active.error];
  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const { page, perPage, offset } = pagination(req.query);
  const where: SQL | undefined = and(
    isNull(testimonials.deletedAt),
    active.value !== undefined ? eq(testimonials.isActive, active.value) : undefined,
    searchFilter(req.query.q),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(testimonials)
      .where(where)
      .orderBy(asc(testimonials.sortOrder), asc(testimonials.createdAt), asc(testimonials.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(testimonials).where(where),
  ]);

  return res.status(200).json({
    data: rows.map(toResponse),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const createTestimonial = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const { display_name, origin, score, comment, sort_order, is_active } = body;

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];

  if (typeof display_name !== 'string' || !display_name.trim()) {
    fields.display_name = ['Nama narasumber wajib diisi.'];
  } else if (display_name.trim().length > 150) {
    fields.display_name = ['Nama narasumber maksimal 150 karakter.'];
  }

  if (origin != null && (typeof origin !== 'string' || origin.trim().length > 200)) {
    fields.origin = ['Asal/keterangan maksimal 200 karakter.'];
  }

  const parsedScore = parseScore(score);
  if (!parsedScore.ok) fields.score = [parsedScore.error];

  if (typeof comment !== 'string' || !comment.trim()) {
    fields.comment = ['Isi testimoni wajib diisi.'];
  } else if (comment.trim().length > MAX_COMMENT_LENGTH) {
    fields.comment = [`Isi testimoni maksimal ${MAX_COMMENT_LENGTH} karakter.`];
  }

  if (sort_order != null && (!Number.isInteger(sort_order) || sort_order < 0)) {
    fields.sort_order = ['sort_order harus berupa bilangan bulat minimal 0.'];
  }
  if (is_active != null && typeof is_active !== 'boolean') {
    fields.is_active = ['is_active harus berupa boolean.'];
  }

  if (Object.keys(fields).length > 0 || !parsedScore.ok) return invalid(res, fields);

  const [row] = await db
    .insert(testimonials)
    .values({
      displayName: display_name.trim(),
      origin: origin?.trim() || null,
      score: parsedScore.value,
      comment: comment.trim(),
      sortOrder: sort_order ?? 0,
      isActive: is_active ?? false,
      createdBy: req.user!.id,
    })
    .returning();

  await logAudit(req.user!.id, 'testimonial.create', row!.id, { after: toResponse(row!) });

  return res.status(201).json({
    data: toResponse(row!),
    message: 'Testimoni berhasil disimpan',
  });
};

export const updateTestimonial = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const body = req.body ?? {};

  const [current] = isUuid(id)
    ? await db
        .select()
        .from(testimonials)
        .where(and(eq(testimonials.id, id), isNull(testimonials.deletedAt)))
        .limit(1)
    : [];

  if (!current) return notFound(res);

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];
  if (Object.keys(body).length === 0) fields.body = ['Minimal kirim satu field untuk diubah.'];

  const { display_name, origin, score, comment, sort_order, is_active } = body;

  if (display_name !== undefined) {
    if (typeof display_name !== 'string' || !display_name.trim()) {
      fields.display_name = ['Nama narasumber wajib diisi.'];
    } else if (display_name.trim().length > 150) {
      fields.display_name = ['Nama narasumber maksimal 150 karakter.'];
    }
  }
  if (origin != null && (typeof origin !== 'string' || origin.trim().length > 200)) {
    fields.origin = ['Asal/keterangan maksimal 200 karakter.'];
  }

  const parsedScore = score === undefined ? null : parseScore(score);
  if (parsedScore && !parsedScore.ok) fields.score = [parsedScore.error];

  if (comment !== undefined) {
    if (typeof comment !== 'string' || !comment.trim()) {
      fields.comment = ['Isi testimoni wajib diisi.'];
    } else if (comment.trim().length > MAX_COMMENT_LENGTH) {
      fields.comment = [`Isi testimoni maksimal ${MAX_COMMENT_LENGTH} karakter.`];
    }
  }
  if (sort_order !== undefined && (!Number.isInteger(sort_order) || sort_order < 0)) {
    fields.sort_order = ['sort_order harus berupa bilangan bulat minimal 0.'];
  }
  if (is_active !== undefined && typeof is_active !== 'boolean') {
    fields.is_active = ['is_active harus berupa boolean.'];
  }

  if (Object.keys(fields).length > 0 || (parsedScore && !parsedScore.ok)) {
    return invalid(res, fields);
  }

  const [updated] = await db
    .update(testimonials)
    .set({
      ...(display_name !== undefined ? { displayName: display_name.trim() } : {}),
      ...(origin !== undefined ? { origin: origin?.trim() || null } : {}),
      ...(parsedScore?.ok ? { score: parsedScore.value } : {}),
      ...(comment !== undefined ? { comment: comment.trim() } : {}),
      ...(sort_order !== undefined ? { sortOrder: sort_order } : {}),
      ...(is_active !== undefined ? { isActive: is_active } : {}),
      updatedBy: req.user!.id,
      updatedAt: new Date(),
    })
    .where(eq(testimonials.id, id))
    .returning();

  await logAudit(req.user!.id, 'testimonial.update', id, {
    before: toResponse(current),
    after: toResponse(updated!),
  });

  return res.status(200).json({
    data: toResponse(updated!),
    message: 'Testimoni berhasil diperbarui',
  });
};

export const deleteTestimonial = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const now = new Date();

  const [deleted] = isUuid(id)
    ? await db
        .update(testimonials)
        .set({ deletedAt: now, deletedBy: req.user!.id, updatedBy: req.user!.id, updatedAt: now })
        .where(and(eq(testimonials.id, id), isNull(testimonials.deletedAt)))
        .returning()
    : [];

  if (!deleted) return notFound(res);

  await logAudit(req.user!.id, 'testimonial.delete', id, { before: toResponse(deleted) });

  return res.status(204).send();
};
