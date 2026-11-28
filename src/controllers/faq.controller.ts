import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, ilike, isNull, or } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { auditLogs, faqs } from '../db/schema';
import { isUuid } from '../utils/validation.util';

const FIELDS = ['question', 'answer', 'sort_order', 'is_active'];

function invalid(res: Response, fields: Record<string, string[]>) {
  return res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields },
  });
}

function notFound(res: Response) {
  return res.status(404).json({
    error: { code: 'FAQ_NOT_FOUND', message: 'FAQ tidak ditemukan.' },
  });
}

function toResponse(row: typeof faqs.$inferSelect) {
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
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
  return or(ilike(faqs.question, pattern), ilike(faqs.answer, pattern));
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
    entityType: 'faq',
    entityId,
    requestId: randomUUID(),
    changesRedacted: changes,
  });
}

export const listPublicFaqs = async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req.query);

  const where = and(eq(faqs.isActive, true), isNull(faqs.deletedAt));

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(faqs)
      .where(where)
      .orderBy(asc(faqs.sortOrder), asc(faqs.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(faqs).where(where),
  ]);

  return res.status(200).json({
    data: rows.map(toResponse),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const listFaqs = async (req: Request, res: Response) => {
  const { is_active } = req.query;
  if (is_active !== undefined && is_active !== 'true' && is_active !== 'false') {
    return invalid(res, { is_active: ['is_active harus bernilai true atau false.'] });
  }

  const { page, perPage, offset } = pagination(req.query);
  const where = and(
    isNull(faqs.deletedAt),
    is_active === 'true' ? eq(faqs.isActive, true) : undefined,
    is_active === 'false' ? eq(faqs.isActive, false) : undefined,
    searchFilter(req.query.q),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(faqs)
      .where(where)
      .orderBy(asc(faqs.sortOrder), asc(faqs.createdAt), asc(faqs.id))
      .limit(perPage)
      .offset(offset),
    db.select({ value: count() }).from(faqs).where(where),
  ]);

  return res.status(200).json({
    data: rows.map(toResponse),
    meta: listMeta(page, perPage, total?.value ?? 0),
  });
};

export const createFaq = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const { question, answer, sort_order, is_active } = body;

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];

  if (typeof question !== 'string' || !question.trim()) {
    fields.question = ['Pertanyaan wajib diisi.'];
  } else if (question.trim().length > 300) {
    fields.question = ['Pertanyaan maksimal 300 karakter.'];
  }
  if (typeof answer !== 'string' || !answer.trim()) {
    fields.answer = ['Jawaban wajib diisi.'];
  } else if (answer.trim().length > 5000) {
    fields.answer = ['Jawaban maksimal 5000 karakter.'];
  }
  if (sort_order != null && (!Number.isInteger(sort_order) || sort_order < 0)) {
    fields.sort_order = ['sort_order harus berupa bilangan bulat minimal 0.'];
  }
  if (is_active != null && typeof is_active !== 'boolean') {
    fields.is_active = ['is_active harus berupa boolean.'];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const [faq] = await db
    .insert(faqs)
    .values({
      question: question.trim(),
      answer: answer.trim(),
      sortOrder: sort_order ?? 0,
      isActive: is_active ?? false,
      createdBy: req.user!.id,
    })
    .returning();

  await logAudit(req.user!.id, 'faq.create', faq!.id, { after: toResponse(faq!) });

  return res.status(201).json({
    data: toResponse(faq!),
    message: 'FAQ berhasil disimpan',
  });
};

export const updateFaq = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const body = req.body ?? {};

  const [current] = isUuid(id)
    ? await db
        .select()
        .from(faqs)
        .where(and(eq(faqs.id, id), isNull(faqs.deletedAt)))
        .limit(1)
    : [];

  if (!current) return notFound(res);

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];
  if (Object.keys(body).length === 0) fields.body = ['Minimal kirim satu field untuk diubah.'];

  const { question, answer, sort_order, is_active } = body;

  if (question !== undefined) {
    if (typeof question !== 'string' || !question.trim()) {
      fields.question = ['Pertanyaan wajib diisi.'];
    } else if (question.trim().length > 300) {
      fields.question = ['Pertanyaan maksimal 300 karakter.'];
    }
  }
  if (answer !== undefined) {
    if (typeof answer !== 'string' || !answer.trim()) {
      fields.answer = ['Jawaban wajib diisi.'];
    } else if (answer.trim().length > 5000) {
      fields.answer = ['Jawaban maksimal 5000 karakter.'];
    }
  }
  if (sort_order !== undefined && (!Number.isInteger(sort_order) || sort_order < 0)) {
    fields.sort_order = ['sort_order harus berupa bilangan bulat minimal 0.'];
  }
  if (is_active !== undefined && typeof is_active !== 'boolean') {
    fields.is_active = ['is_active harus berupa boolean.'];
  }

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const [updated] = await db
    .update(faqs)
    .set({
      ...(question !== undefined && { question: question.trim() }),
      ...(answer !== undefined && { answer: answer.trim() }),
      ...(sort_order !== undefined && { sortOrder: sort_order }),
      ...(is_active !== undefined && { isActive: is_active }),
      updatedBy: req.user!.id,
      updatedAt: new Date(),
    })
    .where(eq(faqs.id, id))
    .returning();

  await logAudit(req.user!.id, 'faq.update', id, {
    before: toResponse(current),
    after: toResponse(updated!),
  });

  return res.status(200).json({
    data: toResponse(updated!),
    message: 'FAQ berhasil diperbarui',
  });
};

export const deleteFaq = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  const now = new Date();

  const [deleted] = isUuid(id)
    ? await db
        .update(faqs)
        .set({ deletedAt: now, deletedBy: req.user!.id, updatedBy: req.user!.id, updatedAt: now })
        .where(and(eq(faqs.id, id), isNull(faqs.deletedAt)))
        .returning()
    : [];

  if (!deleted) return notFound(res);

  await logAudit(req.user!.id, 'faq.delete', id, { before: toResponse(deleted) });

  return res.status(204).send();
};
