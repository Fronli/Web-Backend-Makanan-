import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { Request, Response } from 'express';
import { db } from '../db/db';
import { auditLogs, stories, storyParagraphs, uploads } from '../db/schema';
import { buildUploadUrl } from '../services/upload.service';
import { isUuid } from '../utils/validation.util';

const FIELDS = ['title', 'image_id', 'image_alt', 'paragraphs', 'is_active'];

function invalid(res: Response, fields: Record<string, string[]>) {
  return res.status(422).json({
    error: { code: 'VALIDATION_ERROR', message: 'Data belum valid', fields },
  });
}

async function loadStory() {
  const [story] = await db
    .select()
    .from(stories)
    .where(isNull(stories.deletedAt))
    .orderBy(asc(stories.createdAt))
    .limit(1);

  if (!story) return null;

  const paragraphs = await db
    .select({ content: storyParagraphs.content })
    .from(storyParagraphs)
    .where(eq(storyParagraphs.storyId, story.id))
    .orderBy(asc(storyParagraphs.position));

  const image = story.imageId
    ? (
        await db
          .select({ id: uploads.id, storageKey: uploads.storageKey })
          .from(uploads)
          .where(and(eq(uploads.id, story.imageId), isNull(uploads.deletedAt)))
          .limit(1)
      )[0]
    : undefined;

  return {
    story,
    paragraphs: paragraphs.map((p) => p.content),
    image: image ? { id: image.id, url: buildUploadUrl(image.storageKey), alt: story.imageAlt } : null,
  };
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
    entityType: 'story',
    entityId,
    requestId: randomUUID(),
    changesRedacted: changes,
  });
}

// Shared response shape for both the public and the admin single story.
function toResponse(loaded: NonNullable<Awaited<ReturnType<typeof loadStory>>>) {
  return {
    id: loaded.story.id,
    title: loaded.story.title,
    image_id: loaded.story.imageId,
    image: loaded.image,
    paragraphs: loaded.paragraphs,
    is_active: loaded.story.isActive,
    updated_at: loaded.story.updatedAt,
  };
}

export const getCurrentStory = async (_req: Request, res: Response) => {
  const loaded = await loadStory();

  if (!loaded || !loaded.story.isActive) {
    return res.status(200).json({ data: null });
  }

  return res.status(200).json({ data: toResponse(loaded) });
};

export const getStoryForEditor = async (_req: Request, res: Response) => {
  const loaded = await loadStory();
  return res.status(200).json({ data: loaded ? toResponse(loaded) : null });
};

export const upsertStory = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const { title, image_id, image_alt, paragraphs, is_active } = body;

  const fields: Record<string, string[]> = {};
  const unknownFields = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknownFields.length) fields.body = [`Properti tidak dikenal: ${unknownFields.join(', ')}.`];

  if (typeof title !== 'string' || !title.trim()) {
    fields.title = ['Judul wajib diisi.'];
  } else if (title.trim().length > 200) {
    fields.title = ['Judul maksimal 200 karakter.'];
  }

  if (image_id != null && !isUuid(image_id)) {
    fields.image_id = ['image_id harus berupa UUID yang valid atau null.'];
  }

  // Alt text is required exactly when an image is attached.
  if (image_id != null) {
    if (typeof image_alt !== 'string' || !image_alt.trim()) {
      fields.image_alt = ['Teks alternatif gambar wajib diisi jika ada gambar.'];
    } else if (image_alt.trim().length > 200) {
      fields.image_alt = ['Teks alternatif gambar maksimal 200 karakter.'];
    }
  } else if (image_alt != null) {
    fields.image_alt = ['image_alt harus null jika tidak ada gambar.'];
  }

  if (!Array.isArray(paragraphs) || paragraphs.length < 1 || paragraphs.length > 30) {
    fields.paragraphs = ['paragraphs wajib berisi 1–30 paragraf.'];
  } else if (paragraphs.some((p) => typeof p !== 'string' || !p.trim() || p.trim().length > 5000)) {
    fields.paragraphs = ['Setiap paragraf wajib teks tidak kosong, maksimal 5000 karakter.'];
  }

  if (typeof is_active !== 'boolean') fields.is_active = ['is_active wajib berupa boolean.'];

  if (Object.keys(fields).length > 0) return invalid(res, fields);

  const image = image_id
    ? (
        await db
          .select({ id: uploads.id })
          .from(uploads)
          .where(and(eq(uploads.id, image_id), isNull(uploads.deletedAt)))
          .limit(1)
      )[0]
    : undefined;

  if (image_id && !image) {
    return invalid(res, { image_id: ['Gambar tidak ditemukan. Unggah gambar terlebih dahulu.'] });
  }

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(stories)
      .where(isNull(stories.deletedAt))
      .orderBy(asc(stories.createdAt))
      .limit(1);

    const values = {
      title: title.trim(),
      imageId: image_id ?? null,
      imageAlt: image_id ? image_alt.trim() : null,
      isActive: is_active,
      updatedBy: req.user!.id,
      updatedAt: new Date(),
    };

    let storyId: string;
    let created = false;

    if (existing) {
      storyId = existing.id;
      await tx.update(stories).set(values).where(eq(stories.id, existing.id));
      await tx.delete(storyParagraphs).where(eq(storyParagraphs.storyId, existing.id));
    } else {
      const [inserted] = await tx
        .insert(stories)
        .values({ ...values, createdBy: req.user!.id })
        .returning({ id: stories.id });
      storyId = inserted!.id;
      created = true;
    }

    await tx.insert(storyParagraphs).values(
      paragraphs.map((content: string, index: number) => ({
        storyId,
        position: index + 1,
        content: content.trim(),
      })),
    );

    return { storyId, created };
  });

  await logAudit(req.user!.id, result.created ? 'story.create' : 'story.update', result.storyId, {
    after: { title: title.trim(), paragraphs, is_active, image_id: image_id ?? null },
  });

  const loaded = await loadStory();

  return res.status(result.created ? 201 : 200).json({
    data: loaded ? toResponse(loaded) : null,
    message: result.created ? 'Cerita berhasil disimpan' : 'Cerita berhasil diperbarui',
  });
};
