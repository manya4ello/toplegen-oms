import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { BadRequestException, Injectable } from '@nestjs/common';
import type { AiNetworkPolicy } from './ai-provider.types';

type AddressClass = 'public' | 'private' | 'loopback' | 'link_local' | 'metadata' | 'reserved';

const METADATA_HOSTS = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.azure.internal',
  'instance-data',
]);

const METADATA_IPV4 = new Set(['169.254.169.254', '100.100.100.200']);

function classifyIpv4(address: string): AddressClass {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return 'reserved';
  }
  const [a, b] = parts as [number, number, number, number];
  if (METADATA_IPV4.has(address)) return 'metadata';
  if (a === 127) return 'loopback';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private';
  if (a === 0 || a >= 224 || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))) {
    return 'reserved';
  }
  return 'public';
}

export function classifyAiEndpointAddress(rawAddress: string): AddressClass {
  const address = rawAddress.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(address) === 4) return classifyIpv4(address);
  if (isIP(address) !== 6) return 'reserved';

  if (address === '::1') return 'loopback';
  if (address === '::') return 'reserved';
  if (address.startsWith('::ffff:')) {
    return classifyIpv4(address.slice('::ffff:'.length));
  }
  if (address.startsWith('fe8') || address.startsWith('fe9') || address.startsWith('fea') || address.startsWith('feb')) {
    return 'link_local';
  }
  if (address.startsWith('fc') || address.startsWith('fd')) return 'private';
  if (address.startsWith('ff') || address.startsWith('2001:db8')) return 'reserved';
  return 'public';
}

@Injectable()
export class AiEndpointPolicyService {
  async assertAllowed(rawUrl: string, policy: AiNetworkPolicy): Promise<URL> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new BadRequestException('AI endpoint must be a valid URL');
    }

    if (url.username || url.password || url.hash || url.search) {
      throw new BadRequestException('AI endpoint must not contain credentials, query parameters, or fragments');
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new BadRequestException('AI endpoint must use HTTP or HTTPS');
    }

    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (this.isMetadataHostname(hostname)) {
      throw new BadRequestException('AI endpoint is blocked by the metadata network policy');
    }

    const literalVersion = isIP(hostname);
    const addressClasses = literalVersion
      ? [classifyAiEndpointAddress(hostname)]
      : await this.resolveAddressClasses(hostname);

    for (const addressClass of addressClasses) {
      if (addressClass === 'metadata' || addressClass === 'link_local' || addressClass === 'reserved') {
        throw new BadRequestException('AI endpoint resolves to a blocked network range');
      }
      if (policy === 'public_only' && addressClass !== 'public') {
        throw new BadRequestException('AI endpoint must resolve to a public network address');
      }
    }

    if (url.protocol === 'http:' && policy !== 'allow_private') {
      throw new BadRequestException('Public AI endpoints must use HTTPS');
    }

    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url;
  }

  private isMetadataHostname(hostname: string): boolean {
    return METADATA_HOSTS.has(hostname)
      || hostname.endsWith('.metadata.google.internal')
      || hostname.includes('169.254.169.254')
      || hostname.includes('100.100.100.200');
  }

  private async resolveAddressClasses(hostname: string): Promise<AddressClass[]> {
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return ['loopback'];
    if (hostname.endsWith('.local') || hostname.endsWith('.internal')) return ['private'];

    try {
      const addresses = await lookup(hostname, { all: true, verbatim: true });
      if (addresses.length === 0) throw new Error('no addresses');
      return [...new Set(addresses.map((entry) => classifyAiEndpointAddress(entry.address)))];
    } catch {
      throw new BadRequestException('AI endpoint hostname could not be resolved');
    }
  }
}

export const AI_NO_REDIRECT_FETCH: typeof fetch = (input, init) =>
  fetch(input, { ...init, redirect: 'manual' });
