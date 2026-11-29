import { createHash, timingSafeEqual } from 'node:crypto';

const MIDTRANS_BASE_URL = 'https://api.sandbox.midtrans.com';

export function getServerKey(): string {
  const key = process.env.MIDTRANS_KEY;
  if (!key) throw new Error('MIDTRANS_KEY belum diset di .env');
  return key;
}

function authHeader(): string {
  // Core API uses HTTP Basic with the server key as username and an empty password.
  return `Basic ${Buffer.from(`${getServerKey()}:`).toString('base64')}`;
}

export type QrisChargeResult = {
  transactionId: string;
  orderId: string;
  grossAmount: string;
  transactionStatus: string;
  fraudStatus: string | null;
  qrString: string | null;
  qrUrl: string | null;
  expiryTime: Date | null;
};

/**
 * Creates a dynamic QRIS charge through the Midtrans Core API.
 * Returns null when the provider call fails, so the caller can store an "unknown" attempt and reconcile later.
 */
export async function createQrisCharge(input: {
  orderId: string;
  amount: number;
}): Promise<QrisChargeResult | null> {
  try {
    const response = await fetch(`${MIDTRANS_BASE_URL}/v2/charge`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader(),
      },
      body: JSON.stringify({
        payment_type: 'qris',
        transaction_details: {
          order_id: input.orderId,
          // QRIS does not accept decimals for IDR; send a plain integer string.
          gross_amount: Math.round(input.amount),
        },
        qris: {
          acquire_merchant_id: process.env.MIDTRANS_ACQUIRER_MERCHANT_ID || undefined,
        },
      }),
    });

    const body = (await response.json()) as Record<string, unknown>;

    const statusCode = String(body.status_code ?? '');
    if (!response.ok || !statusCode.startsWith('2')) {
      console.error(
        `[Midtrans] QRIS charge gagal untuk ${input.orderId}:`,
        statusCode,
        body.status_message,
      );
      return null;
    }

    const actions = Array.isArray(body.actions) ? (body.actions as Record<string, string>[]) : [];
    const qrAction = actions.find((a) => a.name === 'generate-qr-code');
    const qrUrlAction = actions.find((a) => a.name === 'generate-qr-code-v2');

    return {
      transactionId: String(body.transaction_id ?? ''),
      orderId: String(body.order_id ?? input.orderId),
      grossAmount: String(body.gross_amount ?? ''),
      transactionStatus: String(body.transaction_status ?? 'pending'),
      fraudStatus: body.fraud_status ? String(body.fraud_status) : null,
      qrString: body.qr_string ? String(body.qr_string) : null,
      qrUrl: (qrAction?.url ?? qrUrlAction?.url) ?? null,
      expiryTime: body.expiry_time ? new Date(String(body.expiry_time).replace(' ', 'T') + '+07:00') : null,
    };
  } catch (error) {
    console.error('[Midtrans] QRIS charge error:', (error as Error).message);
    return null;
  }
}

export type MidtransStatus = {
  transactionId: string | null;
  transactionStatus: string;
  fraudStatus: string | null;
  grossAmount: string | null;
  statusCode: string;
} | null;

/** Asks Midtrans for the current state of a provider order id. */
export async function getTransactionStatus(providerOrderId: string): Promise<MidtransStatus> {
  try {
    const response = await fetch(
      `${MIDTRANS_BASE_URL}/v2/${encodeURIComponent(providerOrderId)}/status`,
      { headers: { Accept: 'application/json', Authorization: authHeader() } },
    );

    const body = (await response.json()) as Record<string, unknown>;
    const statusCode = String(body.status_code ?? '');
    if (!response.ok || !statusCode.startsWith('2')) return null;

    return {
      transactionId: body.transaction_id ? String(body.transaction_id) : null,
      transactionStatus: String(body.transaction_status ?? ''),
      fraudStatus: body.fraud_status ? String(body.fraud_status) : null,
      grossAmount: body.gross_amount ? String(body.gross_amount) : null,
      statusCode,
    };
  } catch (error) {
    console.error('[Midtrans] Get Status error:', (error as Error).message);
    return null;
  }
}

/**
 * Verifies a webhook signature: SHA512(order_id + status_code + gross_amount + ServerKey).
 * Keeps gross_amount exactly as the provider sent it.
 */
export function verifyWebhookSignature(input: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  signatureKey: string;
}): boolean {
  const expected = createHash('sha512')
    .update(`${input.orderId}${input.statusCode}${input.grossAmount}${getServerKey()}`)
    .digest('hex');

  const received = input.signatureKey.toLowerCase();
  if (received.length !== expected.length) return false;

  return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(received, 'utf8'));
}
