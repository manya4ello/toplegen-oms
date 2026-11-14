import { clientIpHeaders } from './client-ip';
import { canonicalOrigin } from '../app/api/email/oauth/_shared';

export function trustedMutationOrigin(request: Request): boolean {
  const rawOrigin = request.headers.get('origin');
  const fetchSite = request.headers.get('sec-fetch-site');
  if (!rawOrigin || (fetchSite && fetchSite !== 'same-origin')) return false;
  try {
    const origin = new URL(rawOrigin);
    if (origin.origin !== rawOrigin || !['https:', 'http:'].includes(origin.protocol)) return false;
    // Configured public installation origin survives an internal Next URL/port.
    if (origin.origin === canonicalOrigin()) return true;
    // The portal may use its own host. Trust proxy host only after validating
    // the existing ingress assertion; arbitrary forwarded headers are insufficient.
    if (!clientIpHeaders(request)) return false;
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
    const proto = request.headers.get('x-forwarded-proto') ?? 'https';
    if (!host || host.includes(',') || !['https', 'http'].includes(proto)) return false;
    const publicSite = new URL(`${proto}://${host}`);
    // Supported local asserting ingress uses HTTP even with a production Next build.
    if (proto === 'http' && !['localhost', '127.0.0.1', '[::1]'].includes(publicSite.hostname)) return false;
    return publicSite.origin === origin.origin;
  } catch { return false; }
}

