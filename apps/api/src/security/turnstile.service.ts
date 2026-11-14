import { Injectable, Logger } from '@nestjs/common';

/**
 * Cloudflare Turnstile siteverify wrapper (FEAT-089).
 *
 * Activation is env-gated: if `TURNSTILE_SECRET_KEY` is unset the service
 * returns `true` for every token, making it a no-op in dev / CI / on
 * deployments where Turnstile hasn't been provisioned yet. When the secret
 * is set, every call hits Cloudflare and the result is enforced.
 *
 * Tokens are single-use server-side — we never cache the verify result.
 */

export const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

interface TurnstileResponse {
  success: boolean;
  'error-codes'?: string[];
  challenge_ts?: string;
  hostname?: string;
  action?: string;
  cdata?: string;
}

@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  /**
   * Whether enforcement is active. Use sparingly — most callers should call
   * `verify` directly and let it short-circuit when disabled. Useful for
   * controllers that want to switch their public response shape.
   */
  isEnabled(): boolean {
    return Boolean(process.env.TURNSTILE_SECRET_KEY);
  }

  /**
   * Verify a Turnstile token. Fail-closed when the secret is set: any error
   * (network, malformed response, Cloudflare returning success=false) is
   * rejected. Fail-open when the secret is unset, so the rest of the app
   * keeps working without provisioning.
   */
  async verify(token: string | null | undefined, remoteIp?: string | null): Promise<boolean> {
    const secret = process.env.TURNSTILE_SECRET_KEY;
    if (!secret) return true;
    if (!token || typeof token !== 'string') return false;

    const params = new URLSearchParams();
    params.set('secret', secret);
    params.set('response', token);
    if (remoteIp) params.set('remoteip', remoteIp);

    let payload: TurnstileResponse;
    try {
      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) {
        this.logger.warn(`Turnstile siteverify HTTP ${res.status}`);
        return false;
      }
      payload = (await res.json()) as TurnstileResponse;
    } catch (err) {
      this.logger.warn(
        `Turnstile siteverify failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }

    if (!payload.success) {
      this.logger.debug(
        `Turnstile rejected token: ${(payload['error-codes'] ?? []).join(',') || 'no-codes'}`,
      );
    }
    return payload.success === true;
  }
}
