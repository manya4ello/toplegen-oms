import { Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

const TTL_MS = 60_000;

interface Entry {
  token: string;
  expiresAt: number;
}

/**
 * One-time, short-lived exchange codes used by the registration → cookie-claim
 * handoff. The web register handler calls /auth/register, gets back a code,
 * embeds it in a redirect URL to the tenant subdomain, and the tenant's
 * /api/session/claim handler exchanges the code for a session token.
 *
 * The code (not the JWT itself) traverses the URL — so referrer, browser
 * history, or proxy logs only ever see a value that is single-use and
 * expires after 60 seconds.
 */
@Injectable()
export class ClaimCodeService {
  private readonly entries = new Map<string, Entry>();

  issue(token: string): string {
    this.sweep();
    const code = randomBytes(32).toString('hex');
    this.entries.set(code, { token, expiresAt: Date.now() + TTL_MS });
    return code;
  }

  consume(code: string): string {
    const entry = this.entries.get(code);
    if (!entry) {
      throw new NotFoundException('Invalid or expired claim code');
    }
    this.entries.delete(code);
    if (entry.expiresAt < Date.now()) {
      throw new NotFoundException('Invalid or expired claim code');
    }
    return entry.token;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [code, entry] of this.entries) {
      if (entry.expiresAt < now) this.entries.delete(code);
    }
  }
}
