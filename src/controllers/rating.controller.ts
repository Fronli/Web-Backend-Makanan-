import { and, asc, count, desc, eq, isNull, type SQL } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { orders, ratings, users } from '../db/schema';
import { isUuid } from '../utils/validation.util';

const STATUSES = ['pending', 'published', 'hidden'];
const MAX_COMMENT_LENGTH = 2000;

function invalid(res: Response, fields: Record<string, string[]>) {
  return res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields },
  });
}

function notFound(res: Response, code = 'RATING_NOT_FOUND', message = 'Ulasan tidak ditemukan.') {
  return res.status(404).json({ error: { code, message } });
}

function pagination(query: Request['query']) {
  const page = Math.max(1, Number(query.page) || 1);
  const perPage = Math.min(100, Math.max(1, Number(query.per_page) || 20));
  return { page, perPage, offset: (page - 1) * perPage };
}

function listMeta(page: number, perPage: number, total: number) {
  return { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) };
}

// Returns an error message when the query value is present but not an integer 1–5.
function scoreFilter(value: unknown) {
  if (value === undefined) return { ok: true as const, value: undefined };
  if (typeof value !== 'string' || !/^[1-5]$/.test(value)) {
    return { ok: false as const, error: 'score harus berupa bilangan bulat 1 sampai 5.' };
  }
  return { ok: true as const, value: Number(value) };
}

export const listPublicRatings = async (req: Request, res: Response) => {
  const score = scoreFilter(req.query.score);
  if (!score.ok) return invalid(res, { score: [score.error] });

  const { page, perPage, offset } = pagination(req.query);
  const where = and(
    eq(ratings.status, 'published'),
    isNull(ratings.deletedAt),
    score.value !== undefined ? eq(ratings.score, score.value) : undefined,
  );

  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: ratings.id,
        score: ratings.score,
        comment: ratings.comment,
        createdAt: ratings.createdAt,
        displayName: users.name,
      })
      .from(ratings)
      .innerJoin(users, eq(ratings.clientId, users.id))
      .where(where)
      .orderBy(desc(ratings.createdAt), desc(ratings.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(ratings).where(where),
  ]);

  // Public responses expose the display name only; never email, phone, or order details.
  return res.status(200).json({
    data: rows.map((row) => ({
      id: row.id,
      display_name: row.displayName,
      score: row.score,
      comment: row.comment,
      created_at: row.createdAt,
    })),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

/**
 * Admin membuat ulasan untuk pesanan pelanggan yang sudah completed.
 * Ulasan selalu terikat ke pemilik order, bukan ke admin yang membuatnya.
 */
export const createRating = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const { order_id, score, comment, status } = body;

  const fields: Record<string, string[]> = {};
  const allowed = ['order_id', 'score', 'comment', 'status'];
  const unknownFields = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];

  if (!isUuid(order_id)) {
    fields.order_id = ['order_id wajib berupa UUID yang valid.'];
  }
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5) {
    fields.score = ['score harus berupa bilangan bulat 1 sampai 5.'];
  }
  if (comment != null && (typeof comment !== 'string' || comment.trim().length > MAX_COMMENT_LENGTH)) {
    fields.comment = [`Komentar maksimal ${MAX_COMMENT_LENGTH} karakter.`];
  }
  if (status !== undefined && !STATUSES.includes(status)) {
    fields.status = [`status harus bernilai ${STATUSES.join(', ')}.`];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const [order] = await db
    .select({ id: orders.id, customerId: orders.customerId, orderStatus: orders.orderStatus })
    .from(orders)
    .where(eq(orders.id, order_id))
    .limit(1);

  if (!order) {
    return invalid(res, { order_id: ['Pesanan tidak ditemukan.'] });
  }
  if (order.orderStatus !== 'completed') {
    return res.status(409).json({
      error: { code: 'ORDER_NOT_COMPLETED', message: 'Ulasan hanya dapat dibuat untuk pesanan selesai.' },
    });
  }

  const [existing] = await db
    .select({ id: ratings.id })
    .from(ratings)
    .where(eq(ratings.orderId, order_id))
    .limit(1);

  if (existing) {
    return res.status(409).json({
      error: { code: 'RATING_ALREADY_EXISTS', message: 'Pesanan ini sudah memiliki ulasan.' },
    });
  }

  const [rating] = await db
    .insert(ratings)
    .values({
      orderId: order_id,
      clientId: order.customerId,
      score,
      comment: comment?.trim() || null,
      status: status ?? 'pending',
      moderatedBy: req.user!.id,
      moderatedAt: new Date(),
    })
    .returning();

  return res.status(201).json({
    data: {
      id: rating!.id,
      order_id: rating!.orderId,
      score: rating!.score,
      comment: rating!.comment,
      status: rating!.status,
      created_at: rating!.createdAt,
    },
    message: 'Ulasan berhasil dibuat',
  });
};

export const listRatings = async (req: Request, res: Response) => {
  const fields: Record<string, string[]> = {};

  const { status, order_id } = req.query;
  if (status !== undefined && !STATUSES.includes(String(status))) {
    fields.status = [`status harus bernilai ${STATUSES.join(', ')}.`];
  }
  if (order_id !== undefined && !isUuid(order_id)) {
    fields.order_id = ['order_id harus berupa UUID yang valid.'];
  }

  const score = scoreFilter(req.query.score);
  if (!score.ok) fields.score = [score.error];

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const { page, perPage, offset } = pagination(req.query);
  const where: SQL | undefined = and(
    isNull(ratings.deletedAt),
    status !== undefined ? eq(ratings.status, String(status) as 'pending' | 'published' | 'hidden') : undefined,
    order_id !== undefined ? eq(ratings.orderId, String(order_id)) : undefined,
    score.value !== undefined ? eq(ratings.score, score.value) : undefined,
  );

  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: ratings.id,
        orderId: ratings.orderId,
        orderNumber: orders.orderNumber,
        clientId: ratings.clientId,
        clientName: users.name,
        clientEmail: users.email,
        score: ratings.score,
        comment: ratings.comment,
        status: ratings.status,
        moderationReason: ratings.moderationReason,
        moderatedBy: ratings.moderatedBy,
        moderatedAt: ratings.moderatedAt,
        createdAt: ratings.createdAt,
        updatedAt: ratings.updatedAt,
      })
      .from(ratings)
      .innerJoin(users, eq(ratings.clientId, users.id))
      .innerJoin(orders, eq(ratings.orderId, orders.id))
      .where(where)
      .orderBy(asc(ratings.status), desc(ratings.createdAt), desc(ratings.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(ratings).where(where),
  ]);

  // The admin list carries everything needed to moderate, so no detail endpoint is required.
  return res.status(200).json({
    data: rows.map((row) => ({
      id: row.id,
      order_id: row.orderId,
      order_number: row.orderNumber,
      client: { id: row.clientId, name: row.clientName, email: row.clientEmail },
      score: row.score,
      comment: row.comment,
      status: row.status,
      moderation_reason: row.moderationReason,
      moderated_by: row.moderatedBy,
      moderated_at: row.moderatedAt,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    })),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const updateRating = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const body = req.body ?? {};

  const [current] = isUuid(id)
    ? await db
        .select({ id: ratings.id, status: ratings.status, moderationReason: ratings.moderationReason })
        .from(ratings)
        .where(and(eq(ratings.id, id), isNull(ratings.deletedAt)))
        .limit(1)
    : [];

  if (!current) return notFound(res);

  const fields: Record<string, string[]> = {};
  const allowed = ['score', 'comment', 'status', 'moderation_reason'];
  const unknownFields = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];

  const { score, comment, status, moderation_reason } = body;

  if (score !== undefined && (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5)) {
    fields.score = ['score harus berupa bilangan bulat 1 sampai 5.'];
  }
  if (comment !== undefined && comment !== null) {
    if (typeof comment !== 'string' || comment.trim().length > MAX_COMMENT_LENGTH) {
      fields.comment = [`Komentar maksimal ${MAX_COMMENT_LENGTH} karakter.`];
    }
  }
  if (status !== undefined && !STATUSES.includes(status)) {
    fields.status = [`status harus bernilai ${STATUSES.join(', ')}.`];
  }
  if (moderation_reason != null && typeof moderation_reason !== 'string') {
    fields.moderation_reason = ['moderation_reason harus berupa teks atau null.'];
  }
  if (score === undefined && comment === undefined && status === undefined && moderation_reason === undefined) {
    fields.body = ['Minimal kirim satu field untuk diubah.'];
  }

  // Hiding a review always needs a recorded reason; publishing/restoring does not.
  const nextStatus = status ?? current.status;
  const reason = moderation_reason === undefined ? undefined : moderation_reason?.trim() || null;
  if (nextStatus === 'hidden' && !reason && !current.moderationReason) {
    fields.moderation_reason = ['Alasan wajib diisi saat menyembunyikan ulasan.'];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const [updated] = await db
    .update(ratings)
    .set({
      ...(score !== undefined && { score }),
      ...(comment !== undefined && { comment: comment?.trim() || null }),
      ...(status !== undefined && { status }),
      ...(reason !== undefined && { moderationReason: reason }),
      // Restoring to published/pending clears the stale moderation trail.
      ...(status !== undefined && status !== 'hidden' && reason === undefined && { moderationReason: null }),
      moderatedBy: req.user!.id,
      moderatedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(ratings.id, id))
    .returning();

  return res.status(200).json({
    data: {
      id: updated!.id,
      order_id: updated!.orderId,
      score: updated!.score,
      comment: updated!.comment,
      status: updated!.status,
      moderation_reason: updated!.moderationReason,
      moderated_at: updated!.moderatedAt,
    },
    message: 'Ulasan berhasil diperbarui',
  });
};

/** Soft delete oleh admin, wajib menyertakan alasan agar jejak audit jelas. */
export const deleteRating = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const body = req.body ?? {};
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

  if (!reason) {
    return invalid(res, { reason: ['Alasan penghapusan wajib diisi.'] });
  }
  if (reason.length > 1000) {
    return invalid(res, { reason: ['Alasan penghapusan maksimal 1000 karakter.'] });
  }

  const now = new Date();
  const [deleted] = isUuid(id)
    ? await db
        .update(ratings)
        .set({
          deletedAt: now,
          deletedBy: req.user!.id,
          deletionReason: reason,
          updatedAt: now,
        })
        .where(and(eq(ratings.id, id), isNull(ratings.deletedAt)))
        .returning({ id: ratings.id })
    : [];

  if (!deleted) return notFound(res);

  return res.status(204).send();
};
