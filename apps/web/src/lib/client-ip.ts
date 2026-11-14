import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/** Strict literals only; URL canonicalization is used only after node:net validation. */
export function normalizeClientIp(value: string | undefined): string | null {
  if (!value || value.includes('%')) return null;
  const family = isIP(value);
  if (family === 4) return value;
  if (family !== 6) return null;
  const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  // URL serializes dotted IPv4 tails as hex, including all equivalent mapped forms.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1]!, 16);
  const low = parseInt(mapped[2]!, 16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join('.');
}

/**
 * Fetch Headers joins duplicates with commas, which both strict validators reject.
 * Next Request has no socket: local development also needs an asserting ingress.
 * Call only from BFF routes targeting the configured own API, with redirects disabled.
 */
export function clientIpHeaders(request: Request): Record<string, string> | null {
  const secret = process.env.AUTH_CLIENT_IP_SECRET;
  const proof = request.headers.get('x-auth-client-proof');
  if (!secret || secret.length !== 64 || !/^[0-9a-f]{64}$/.test(secret) ||
      !proof || proof.length !== 64 || !/^[0-9a-f]{64}$/.test(proof)) return null;
  if (!timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(secret, 'hex'))) return null;
  const ip = normalizeClientIp(request.headers.get('x-auth-client-ip') ?? undefined);
  if (!ip) return null;
  return { 'X-Auth-Client-IP': ip, 'X-Auth-Client-Proof': secret };
}
