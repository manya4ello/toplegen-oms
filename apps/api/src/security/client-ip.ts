import { ForbiddenException, SetMetadata } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const REQUIRE_CLIENT_IP = 'auth:require-client-ip';
export const RequireClientIp = () => SetMetadata(REQUIRE_CLIENT_IP, true);

export interface ClientIpRequest {
  rawHeaders?: string[];
  socket?: { remoteAddress?: string };
}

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

function uniqueRawHeader(req: ClientIpRequest, name: string): string | null {
  const values: string[] = [];
  const raw = req.rawHeaders ?? [];
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i]?.toLowerCase() === name) values.push(raw[i + 1] ?? '');
  }
  return values.length === 1 ? values[0]! : null;
}

export function verifiedClientIp(req: ClientIpRequest): string | null {
  const secret = process.env.AUTH_CLIENT_IP_SECRET;
  const proof = uniqueRawHeader(req, 'x-auth-client-proof');
  if (!secret || secret.length !== 64 || !/^[0-9a-f]{64}$/.test(secret) ||
      !proof || proof.length !== 64 || !/^[0-9a-f]{64}$/.test(proof)) return null;
  if (!timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(secret, 'hex'))) return null;
  return normalizeClientIp(uniqueRawHeader(req, 'x-auth-client-ip') ?? undefined);
}

/** Sensitive routes may use the actual socket only in explicit development/test mode. */
export function resolveClientIp(req: ClientIpRequest, required = false): string | null {
  const verified = verifiedClientIp(req);
  if (verified) return verified;
  if (required && !['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
    throw new ForbiddenException('Verified client identity required');
  }
  const socket = normalizeClientIp(req.socket?.remoteAddress);
  if (required && !socket) throw new ForbiddenException('Verified client identity required');
  return socket;
}
