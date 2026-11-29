import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  pgSequence,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

// ============================================================================
// Shared Column Helpers
// ============================================================================

const baseColumns = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

const updatedAtColumn = () => ({
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

const contentAuditColumns = () => ({
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'restrict' }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by').references(() => users.id, { onDelete: 'restrict' }),
  ...updatedAtColumn(),
});

// ============================================================================
// 1. Akun & Autentikasi
// ============================================================================

export const users = pgTable(
  'users',
  {
    ...baseColumns(),
    name: varchar('name', { length: 150 }).notNull(),
    email: varchar('email', { length: 254 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    role: varchar('role', { length: 10 }).$type<'client' | 'admin'>().notNull().default('client'),
    isActive: boolean('is_active').notNull().default(true),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    ...updatedAtColumn(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('users_email_uq').on(sql`lower(${t.email})`)],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    ...baseColumns(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    tokenHash: text('token_hash').notNull().unique('auth_sessions_token_hash_uq'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('auth_sessions_user_expires_idx').on(t.userId, t.expiresAt),
    index('auth_sessions_expires_at_idx').on(t.expiresAt),
  ],
);

export const registration_otp_table = pgTable('registration_otp_table', {
  user_id: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  otp_hash: varchar('otp_hash', { length: 255 }).notNull(),
  expires_at: timestamp('expires_at', { withTimezone: true }).notNull(),
  attempts: integer('attempts').default(0).notNull(),
  last_sent_at: timestamp('last_sent_at', { withTimezone: true }).defaultNow().notNull(),
});

// ============================================================================
// 2. Konten Admin (Uploads, Banner, FAQ, Story, Menu, Testimoni)
// ============================================================================

export const uploads = pgTable('uploads', {
  ...baseColumns(),
  purpose: varchar('purpose', { length: 10 }).$type<'banner' | 'story' | 'menu'>().notNull(),
  storageKey: text('storage_key').notNull().unique('uploads_storage_key_uq'),
  mimeType: varchar('mime_type', { length: 50 }).notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  ...contentAuditColumns(),
});

export const banners = pgTable(
  'banners',
  {
    ...baseColumns(),
    title: varchar('title', { length: 150 }).notNull(),
    subtitle: varchar('subtitle', { length: 500 }),
    imageId: uuid('image_id')
      .notNull()
      .references(() => uploads.id, { onDelete: 'restrict' }),
    imageAlt: varchar('image_alt', { length: 200 }).notNull(),
    buttonLabel: varchar('button_label', { length: 100 }),
    buttonUrl: text('button_url'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(false),
    ...contentAuditColumns(),
  },
  (t) => [
    index('banners_active_sort_idx')
      .on(t.sortOrder, t.id)
      .where(sql`${t.isActive} = true AND ${t.deletedAt} IS NULL`),
  ],
);

export const faqs = pgTable(
  'faqs',
  {
    ...baseColumns(),
    question: varchar('question', { length: 300 }).notNull(),
    answer: varchar('answer', { length: 5000 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(false),
    ...contentAuditColumns(),
  },
  (t) => [
    index('faqs_active_sort_idx')
      .on(t.sortOrder, t.id)
      .where(sql`${t.isActive} = true AND ${t.deletedAt} IS NULL`),
  ],
);

export const stories = pgTable(
  'stories',
  {
    ...baseColumns(),
    title: varchar('title', { length: 200 }).notNull(),
    // Nullable so admin can remove the image without deleting the story.
    imageId: uuid('image_id').references(() => uploads.id, { onDelete: 'restrict' }),
    imageAlt: varchar('image_alt', { length: 200 }),
    isActive: boolean('is_active').notNull().default(false),
    ...contentAuditColumns(),
  },
  (t) => [
    uniqueIndex('stories_one_active_uq')
      .on(t.isActive)
      .where(sql`${t.isActive} = true AND ${t.deletedAt} IS NULL`),
  ],
);

export const storyParagraphs = pgTable(
  'story_paragraphs',
  {
    ...baseColumns(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    content: varchar('content', { length: 5000 }).notNull(),
    ...updatedAtColumn(),
  },
  (t) => [unique('story_paragraphs_story_position_uq').on(t.storyId, t.position)],
);

export const menus = pgTable(
  'menus',
  {
    ...baseColumns(),
    name: varchar('name', { length: 150 }).notNull(),
    description: varchar('description', { length: 2000 }),
    category: varchar('category', { length: 10 }).$type<'makanan' | 'minuman'>().notNull(),
    price: bigint('price', { mode: 'number' }).notNull(),
    imageId: uuid('image_id')
      .notNull()
      .references(() => uploads.id, { onDelete: 'restrict' }),
    imageAlt: varchar('image_alt', { length: 200 }).notNull(),
    isAvailable: boolean('is_available').notNull().default(true),
    isActive: boolean('is_active').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    ...contentAuditColumns(),
  },
  (t) => [
    check('menus_price_pos_chk', sql`${t.price} > 0`),
    index('menus_active_catalog_idx')
      .on(t.category, t.isAvailable, t.sortOrder, t.id)
      .where(sql`${t.isActive} = true AND ${t.deletedAt} IS NULL`),
  ],
);

export const testimonials = pgTable(
  'testimonials',
  {
    ...baseColumns(),
    displayName: varchar('display_name', { length: 150 }).notNull(),
    origin: varchar('origin', { length: 200 }),
    score: numeric('score', { precision: 2, scale: 1, mode: 'number' }).notNull(),
    comment: varchar('comment', { length: 2000 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(false),
    ...contentAuditColumns(),
  },
  (t) => [
    check('testimonials_score_range_chk', sql`${t.score} >= 1 AND ${t.score} <= 5`),
    index('testimonials_active_sort_idx')
      .on(t.sortOrder, t.id)
      .where(sql`${t.isActive} = true AND ${t.deletedAt} IS NULL`),
  ],
);

// ============================================================================
// 3. Pesanan, Pembayaran, Pickup, & Rating
// ============================================================================

// Order numbers use a sequence, never COUNT(*) + 1 (see schemadatabase.md).
export const orderNumberSequence = pgSequence('order_number_seq');

export type OrderStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'preparing'
  | 'ready'
  | 'completed'
  | 'cancelled'
  | 'expired';

export type PaymentStatus =
  | 'unpaid'
  | 'pending'
  | 'paid'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'partially_refunded'
  | 'refunded'
  | 'disputed';

export const orders = pgTable(
  'orders',
  {
    ...baseColumns(),
    orderNumber: varchar('order_number', { length: 50 })
      .notNull()
      .unique('orders_order_number_uq'),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    customerName: varchar('customer_name', { length: 150 }).notNull(),
    customerPhone: varchar('customer_phone', { length: 16 }).notNull(),
    notes: varchar('notes', { length: 1000 }),
    orderStatus: varchar('order_status', { length: 25 })
      .$type<OrderStatus>()
      .notNull()
      .default('awaiting_payment'),
    paymentStatus: varchar('payment_status', { length: 25 })
      .$type<PaymentStatus>()
      .notNull()
      .default('unpaid'),
    subtotal: bigint('subtotal', { mode: 'number' }).notNull(),
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0),
    serviceFee: bigint('service_fee', { mode: 'number' }).notNull().default(0),
    total: bigint('total', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('IDR'),
    paymentExpiresAt: timestamp('payment_expires_at', { withTimezone: true }).notNull(),
    cancellationPending: boolean('cancellation_pending').notNull().default(false),
    cancellationRequestedAt: timestamp('cancellation_requested_at', { withTimezone: true }),
    requiresReview: boolean('requires_review').notNull().default(false),
    reviewReason: text('review_reason'),
    fulfillmentPaymentId: uuid('fulfillment_payment_id').references(
      (): AnyPgColumn => paymentAttempts.id,
      { onDelete: 'restrict' },
    ),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    preparingAt: timestamp('preparing_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by').references(() => users.id, { onDelete: 'restrict' }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    ...updatedAtColumn(),
  },
  (t) => [
    check(
      'orders_total_sum_chk',
      sql`${t.total} > 0 AND ${t.total} = ${t.subtotal} + ${t.taxAmount} + ${t.serviceFee}`,
    ),
    index('orders_customer_created_idx').on(t.customerId, t.createdAt.desc()),
    index('orders_status_created_idx').on(t.orderStatus, t.createdAt.desc()),
    index('orders_payment_status_created_idx').on(t.paymentStatus, t.createdAt.desc()),
    index('orders_awaiting_payment_expires_idx')
      .on(t.paymentExpiresAt)
      .where(sql`${t.orderStatus} = 'awaiting_payment'`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    ...baseColumns(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    menuId: uuid('menu_id')
      .notNull()
      .references(() => menus.id, { onDelete: 'restrict' }),
    menuName: varchar('menu_name', { length: 150 }).notNull(),
    unitPrice: bigint('unit_price', { mode: 'number' }).notNull(),
    quantity: smallint('quantity').notNull(),
    lineTotal: bigint('line_total', { mode: 'number' }).notNull(),
    notes: varchar('notes', { length: 300 }),
  },
  (t) => [
    unique('order_item_menu_uq').on(t.orderId, t.menuId),
    check('order_items_quantity_chk', sql`${t.quantity} >= 1 AND ${t.quantity} <= 99`),
    check('order_items_line_total_chk', sql`${t.lineTotal} = ${t.unitPrice} * ${t.quantity}`),
  ],
);

export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    ...baseColumns(),
    orderId: uuid('order_id')
      .notNull()
      .references((): AnyPgColumn => orders.id, { onDelete: 'restrict' }),
    provider: varchar('provider', { length: 20 }).notNull().default('midtrans'),
    environment: varchar('environment', { length: 10 })
      .$type<'sandbox' | 'production'>()
      .notNull(),
    providerOrderId: varchar('provider_order_id', { length: 100 }).notNull(),
    providerTransactionId: varchar('provider_transaction_id', { length: 150 }),
    initializationStatus: varchar('initialization_status', { length: 15 })
      .$type<'initializing' | 'unknown' | 'ready' | 'failed'>()
      .notNull()
      .default('initializing'),
    paymentStatus: varchar('payment_status', { length: 25 })
      .$type<PaymentStatus>()
      .notNull()
      .default('unpaid'),
    isActive: boolean('is_active').notNull().default(true),
    snapTokenEncrypted: text('snap_token_encrypted'),
    redirectUrl: text('redirect_url'),
    // Dynamic QRIS (Core API /v2/charge) returns a QR payload and an expiry, not a Snap session.
    qrString: text('qr_string'),
    qrUrl: text('qr_url'),
    providerStatus: varchar('provider_status', { length: 50 }),
    fraudStatus: varchar('fraud_status', { length: 30 }),
    paymentType: varchar('payment_type', { length: 50 }),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('IDR'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    lastErrorCode: varchar('last_error_code', { length: 100 }),
    ...updatedAtColumn(),
  },
  (t) => [
    uniqueIndex('payment_attempts_provider_order_uq').on(
      t.provider,
      t.environment,
      t.providerOrderId,
    ),
    uniqueIndex('provider_transaction_uq')
      .on(t.provider, t.environment, t.providerTransactionId)
      .where(sql`${t.providerTransactionId} IS NOT NULL`),
    uniqueIndex('payment_one_active_uq')
      .on(t.orderId)
      .where(sql`${t.isActive} = true`),
    index('payment_attempts_order_created_idx').on(t.orderId, t.createdAt.desc()),
    index('payment_attempts_paid_at_idx').on(t.paidAt),
  ],
);

export const pickupVerifications = pgTable(
  'pickup_verifications',
  {
    ...baseColumns(),
    orderId: uuid('order_id')
      .notNull()
      .unique('pickup_order_uq')
      .references(() => orders.id, { onDelete: 'restrict' }),
    codeCiphertext: text('code_ciphertext').notNull(),
    codeHmac: text('code_hmac').notNull(),
    encryptionKeyVersion: varchar('encryption_key_version', { length: 50 }).notNull(),
    hmacKeyVersion: varchar('hmac_key_version', { length: 50 }).notNull(),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    attemptWindowStartedAt: timestamp('attempt_window_started_at', { withTimezone: true }),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    usedAt: timestamp('used_at', { withTimezone: true }),
    verifiedBy: uuid('verified_by').references(() => users.id, { onDelete: 'restrict' }),
    ...updatedAtColumn(),
  },
  (t) => [
    check(
      'pickup_verifications_used_pair_chk',
      sql`(${t.usedAt} IS NULL) = (${t.verifiedBy} IS NULL)`,
    ),
  ],
);

export const ratings = pgTable(
  'ratings',
  {
    ...baseColumns(),
    orderId: uuid('order_id')
      .notNull()
      .unique('rating_order_uq')
      .references(() => orders.id, { onDelete: 'restrict' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    score: smallint('score').notNull(),
    comment: varchar('comment', { length: 2000 }),
    status: varchar('status', { length: 15 })
      .$type<'pending' | 'published' | 'hidden'>()
      .notNull()
      .default('pending'),
    moderationReason: text('moderation_reason'),
    moderatedBy: uuid('moderated_by').references(() => users.id, { onDelete: 'restrict' }),
    moderatedAt: timestamp('moderated_at', { withTimezone: true }),
    ...updatedAtColumn(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedBy: uuid('deleted_by').references(() => users.id, { onDelete: 'restrict' }),
    deletionReason: text('deletion_reason'),
  },
  (t) => [
    check('ratings_score_range_chk', sql`${t.score} >= 1 AND ${t.score} <= 5`),
    index('ratings_published_created_idx')
      .on(t.createdAt.desc())
      .where(sql`${t.status} = 'published' AND ${t.deletedAt} IS NULL`),
    index('ratings_client_created_idx').on(t.clientId, t.createdAt.desc()),
  ],
);

// ============================================================================
// 4. Keandalan (Webhook, Adjustment, Idempotency) & Audit
// ============================================================================

export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    ...baseColumns(),
    provider: varchar('provider', { length: 20 }).notNull().default('midtrans'),
    environment: varchar('environment', { length: 10 })
      .$type<'sandbox' | 'production'>()
      .notNull(),
    fingerprint: char('fingerprint', { length: 64 }).notNull(),
    providerOrderId: varchar('provider_order_id', { length: 100 }).notNull(),
    providerTransactionId: varchar('provider_transaction_id', { length: 150 }),
    paymentAttemptId: uuid('payment_attempt_id').references(() => paymentAttempts.id, {
      onDelete: 'restrict',
    }),
    providerStatus: varchar('provider_status', { length: 50 }).notNull(),
    providerOccurredAt: timestamp('provider_occurred_at', { withTimezone: true }),
    grossAmountRaw: varchar('gross_amount_raw', { length: 50 }).notNull(),
    payloadRedacted: jsonb('payload_redacted').$type<Record<string, unknown>>().notNull(),
    signatureVerified: boolean('signature_verified').notNull().default(true),
    processingStatus: varchar('processing_status', { length: 15 })
      .$type<'received' | 'processing' | 'processed' | 'retry' | 'ignored' | 'dead_letter'>()
      .notNull()
      .default('received'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastErrorCode: varchar('last_error_code', { length: 100 }),
    ...updatedAtColumn(),
  },
  (t) => [
    unique('payment_webhook_events_fingerprint_uq').on(t.provider, t.environment, t.fingerprint),
    index('payment_webhook_events_status_retry_idx').on(t.processingStatus, t.nextRetryAt),
    index('payment_webhook_events_provider_order_idx').on(
      t.provider,
      t.environment,
      t.providerOrderId,
    ),
  ],
);

export const paymentAdjustments = pgTable(
  'payment_adjustments',
  {
    ...baseColumns(),
    paymentAttemptId: uuid('payment_attempt_id')
      .notNull()
      .references(() => paymentAttempts.id, { onDelete: 'restrict' }),
    kind: varchar('kind', { length: 25 }).$type<'refund' | 'chargeback'>().notNull(),
    providerReference: varchar('provider_reference', { length: 150 }),
    eventKey: varchar('event_key', { length: 200 }).notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    sourceWebhookId: uuid('source_webhook_id').references(() => paymentWebhookEvents.id, {
      onDelete: 'restrict',
    }),
  },
  (t) => [
    unique('payment_adjustments_attempt_event_uq').on(t.paymentAttemptId, t.eventKey),
    index('payment_adjustments_kind_occurred_idx').on(t.kind, t.occurredAt),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    ...baseColumns(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    scope: varchar('scope', { length: 200 }).notNull(),
    key: varchar('key', { length: 200 }).notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(),
    status: varchar('status', { length: 15 })
      .$type<'processing' | 'completed' | 'retryable'>()
      .notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'restrict' }),
    paymentAttemptId: uuid('payment_attempt_id').references(() => paymentAttempts.id, {
      onDelete: 'restrict',
    }),
    responseStatus: smallint('response_status'),
    responseBodyRedacted: jsonb('response_body_redacted').$type<Record<string, unknown>>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    ...updatedAtColumn(),
  },
  (t) => [
    unique('idempotency_keys_user_scope_key_uq').on(t.userId, t.scope, t.key),
    index('idempotency_keys_expires_at_idx').on(t.expiresAt),
  ],
);

export const orderStatusHistories = pgTable(
  'order_status_histories',
  {
    ...baseColumns(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    paymentAttemptId: uuid('payment_attempt_id').references(() => paymentAttempts.id, {
      onDelete: 'restrict',
    }),
    statusType: varchar('status_type', { length: 15 })
      .$type<'order' | 'payment' | 'review' | 'cancellation'>()
      .notNull(),
    fromValue: varchar('from_value', { length: 30 }),
    toValue: varchar('to_value', { length: 30 }).notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    source: varchar('source', { length: 20 })
      .$type<'client' | 'admin' | 'webhook' | 'worker'>()
      .notNull(),
    reason: text('reason'),
    requestId: varchar('request_id', { length: 100 }).notNull(),
  },
  (t) => [index('order_status_histories_order_created_idx').on(t.orderId, t.createdAt, t.id)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    ...baseColumns(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    source: varchar('source', { length: 20 })
      .$type<'client' | 'admin' | 'webhook' | 'worker'>()
      .notNull(),
    action: varchar('action', { length: 100 }).notNull(),
    entityType: varchar('entity_type', { length: 50 }).notNull(),
    entityId: uuid('entity_id'),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'restrict' }),
    requestId: varchar('request_id', { length: 100 }).notNull(),
    reason: text('reason'),
    changesRedacted: jsonb('changes_redacted').$type<Record<string, unknown>>(),
  },
  (t) => [
    index('audit_logs_entity_created_idx').on(t.entityType, t.entityId, t.createdAt),
    index('audit_logs_order_created_idx').on(t.orderId, t.createdAt),
  ],
);

// ============================================================================
// 5. Ekstensi Form Kontak
// ============================================================================

export const contactMessages = pgTable(
  'contact_messages',
  {
    ...baseColumns(),
    clientId: uuid('client_id').references(() => users.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 150 }).notNull(),
    subject: varchar('subject', { length: 300 }).notNull(),
    message: varchar('message', { length: 5000 }).notNull(),
    status: varchar('status', { length: 15 })
      .$type<'new' | 'read' | 'resolved'>()
      .notNull()
      .default('new'),
    handledBy: uuid('handled_by').references(() => users.id, { onDelete: 'restrict' }),
    handledAt: timestamp('handled_at', { withTimezone: true }),
    ...updatedAtColumn(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [index('contact_messages_status_created_idx').on(t.status, t.createdAt.desc())],
);
