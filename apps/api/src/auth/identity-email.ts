export type IdentityDelivery = 'accepted' | 'rejected' | 'unknown';
export const IDENTITY_EMAIL_TIMEOUT_MS = 2500;

/** One attempt. An ambiguous provider response must never become an automatic resend. */
export async function submitIdentityEmail(to: string, subject: string, html: string): Promise<IdentityDelivery> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return 'rejected';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IDENTITY_EMAIL_TIMEOUT_MS);
  try {
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM ?? 'noreply@toplegen.com', to: [to], subject, html }), signal: controller.signal,
    });
    void result.body?.cancel().catch(() => undefined);
    return result.ok ? 'accepted' : result.status >= 500 ? 'unknown' : 'rejected';
  } catch { return 'unknown'; } finally { clearTimeout(timer); }
}
