import { resolve4, resolve6, resolveCname } from 'node:dns/promises';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { Inject, Injectable, Optional } from '@nestjs/common';

export const MAIL_SERVER_DNS_RESOLVER = Symbol('MAIL_SERVER_DNS_RESOLVER');
export const MAIL_SERVER_PRIVATE_ALLOWLIST_SOURCE = Symbol(
  'MAIL_SERVER_PRIVATE_ALLOWLIST_SOURCE',
);

export const MAIL_SERVER_PURPOSES = [
  'smtp_implicit_tls',
  'smtp_starttls',
  'imap_implicit_tls',
] as const;

export type MailServerPurpose = (typeof MAIL_SERVER_PURPOSES)[number];

export interface MailServerDnsResolver {
  resolve4(
    hostname: string,
  ): Promise<readonly (string | { address: string; ttl?: number })[]>;
  resolve6(
    hostname: string,
  ): Promise<readonly (string | { address: string; ttl?: number })[]>;
  resolveCname(hostname: string): Promise<readonly string[]>;
}

export type MailServerPrivateAllowlistSource = () => string | undefined;

export interface ResolveMailServerEndpointInput {
  hostname: string;
  port: number;
  purpose: MailServerPurpose;
}

export interface ApprovedMailServerEndpoint {
  hostname: string;
  port: number;
  purpose: MailServerPurpose;
  pinnedAddress: string;
  family: 4 | 6;
  addressClass: 'public' | 'private';
  tlsServername: string;
}

export type MailServerNetworkPolicyErrorCode =
  | 'MAIL_SERVER_HOSTNAME_INVALID'
  | 'MAIL_SERVER_PORT_INVALID'
  | 'MAIL_SERVER_PURPOSE_INVALID'
  | 'MAIL_SERVER_PRIVATE_POLICY_INVALID'
  | 'MAIL_SERVER_DNS_FAILED'
  | 'MAIL_SERVER_DNS_EMPTY'
  | 'MAIL_SERVER_DNS_AMBIGUOUS_CNAME'
  | 'MAIL_SERVER_DNS_CNAME_LOOP'
  | 'MAIL_SERVER_DNS_CNAME_DEPTH'
  | 'MAIL_SERVER_ADDRESS_BLOCKED'
  | 'MAIL_SERVER_MIXED_ADDRESS_CLASSES'
  | 'MAIL_SERVER_PUBLIC_PORT_BLOCKED'
  | 'MAIL_SERVER_PRIVATE_RULE_REQUIRED'
  | 'MAIL_SERVER_PRIVATE_CIDR_ESCAPE';

export class MailServerNetworkPolicyError extends Error {
  constructor(readonly code: MailServerNetworkPolicyErrorCode) {
    super('Mail server endpoint is not allowed by network policy');
    this.name = 'MailServerNetworkPolicyError';
  }
}

interface PrivateRule {
  hostname: string;
  purpose: MailServerPurpose;
  port: number;
  cidrs: ParsedCidr[];
}

interface ParsedAddress {
  address: string;
  family: 4 | 6;
  value: bigint;
  addressClass: 'public' | 'private' | 'blocked';
}

interface ParsedCidr {
  family: 4 | 6;
  prefix: number;
  network: bigint;
}

const SYSTEM_DNS_RESOLVER: MailServerDnsResolver = {
  resolve4: (hostname) => resolve4(hostname, { ttl: true }),
  resolve6: (hostname) => resolve6(hostname, { ttl: true }),
  resolveCname: (hostname) => resolveCname(hostname),
};

const DEFAULT_PRIVATE_ALLOWLIST_SOURCE: MailServerPrivateAllowlistSource = () =>
  process.env.EMAIL_SMTP_IMAP_PRIVATE_ALLOWLIST_JSON;

const PUBLIC_SAFE_PORTS: Readonly<
  Record<MailServerPurpose, ReadonlySet<number>>
> = {
  smtp_implicit_tls: new Set([465]),
  smtp_starttls: new Set([587]),
  imap_implicit_tls: new Set([993]),
};

const MAX_CNAME_DEPTH = 8;
const MAX_POLICY_BYTES = 64 * 1024;
const MAX_PRIVATE_RULES = 128;
const MAX_CIDRS_PER_RULE = 32;
const PURPOSE_SET = new Set<string>(MAIL_SERVER_PURPOSES);
const OPTIONAL_DNS_ERRORS = new Set([
  'ENODATA',
  'ENOTFOUND',
  'ENOENT',
  'NODATA',
  'NOTFOUND',
]);
const METADATA_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.azure.internal',
  'instance-data',
]);

@Injectable()
export class MailServerNetworkPolicyService {
  private readonly resolver: MailServerDnsResolver;
  private readonly allowlistSource: MailServerPrivateAllowlistSource;

  constructor(
    @Optional()
    @Inject(MAIL_SERVER_DNS_RESOLVER)
    resolver?: MailServerDnsResolver,
    @Optional()
    @Inject(MAIL_SERVER_PRIVATE_ALLOWLIST_SOURCE)
    allowlistSource?: MailServerPrivateAllowlistSource,
  ) {
    this.resolver = resolver ?? SYSTEM_DNS_RESOLVER;
    this.allowlistSource = allowlistSource ?? DEFAULT_PRIVATE_ALLOWLIST_SOURCE;
  }

  async resolveForConnection(
    input: ResolveMailServerEndpointInput,
  ): Promise<ApprovedMailServerEndpoint> {
    const hostname = canonicalizeMailServerHostname(input.hostname);
    const purpose = requirePurpose(input.purpose);
    const port = requirePort(input.port);
    const privateRules = parsePrivateRules(this.allowlistSource());
    const addresses = await this.resolveAllAddresses(hostname);
    const classes = new Set(addresses.map((entry) => entry.addressClass));

    if (classes.has('blocked')) {
      throw policyError('MAIL_SERVER_ADDRESS_BLOCKED');
    }
    if (classes.size !== 1) {
      throw policyError('MAIL_SERVER_MIXED_ADDRESS_CLASSES');
    }

    const addressClass = addresses[0]?.addressClass;
    if (addressClass !== 'public' && addressClass !== 'private') {
      throw policyError('MAIL_SERVER_ADDRESS_BLOCKED');
    }

    if (addressClass === 'public') {
      if (!PUBLIC_SAFE_PORTS[purpose].has(port)) {
        throw policyError('MAIL_SERVER_PUBLIC_PORT_BLOCKED');
      }
    } else {
      const rule = privateRules.find(
        (candidate) =>
          candidate.hostname === hostname &&
          candidate.purpose === purpose &&
          candidate.port === port,
      );
      if (!rule) throw policyError('MAIL_SERVER_PRIVATE_RULE_REQUIRED');
      if (
        addresses.some(
          (address) =>
            !rule.cidrs.some((cidr) => addressFallsInside(address, cidr)),
        )
      ) {
        throw policyError('MAIL_SERVER_PRIVATE_CIDR_ESCAPE');
      }
    }

    const pinned = [...addresses].sort(compareAddresses)[0];
    if (!pinned) throw policyError('MAIL_SERVER_DNS_EMPTY');
    return {
      hostname,
      port,
      purpose,
      pinnedAddress: pinned.address,
      family: pinned.family,
      addressClass,
      tlsServername: hostname,
    };
  }

  private async resolveAllAddresses(
    initialHostname: string,
  ): Promise<ParsedAddress[]> {
    const visited = new Set<string>();
    const addresses = new Map<string, ParsedAddress>();
    let hostname = initialHostname;

    for (let depth = 0; depth <= MAX_CNAME_DEPTH; depth += 1) {
      if (visited.has(hostname)) {
        throw policyError('MAIL_SERVER_DNS_CNAME_LOOP');
      }
      visited.add(hostname);
      assertHostnameNotMetadata(hostname);

      const [ipv4, ipv6, cnames] = await Promise.all([
        this.resolveOptional(() => this.resolver.resolve4(hostname)),
        this.resolveOptional(() => this.resolver.resolve6(hostname)),
        this.resolveOptional(() => this.resolver.resolveCname(hostname)),
      ]);
      for (const answer of [...ipv4, ...ipv6]) {
        const rawAddress = typeof answer === 'string' ? answer : answer.address;
        const parsed = parseAddress(rawAddress);
        if (!parsed) throw policyError('MAIL_SERVER_ADDRESS_BLOCKED');
        addresses.set(`${parsed.family}:${parsed.value}`, parsed);
      }

      const normalizedCnames = [
        ...new Set(
          cnames.map((answer) => canonicalizeMailServerHostname(answer)),
        ),
      ];
      if (normalizedCnames.length === 0) break;
      if (normalizedCnames.length !== 1) {
        throw policyError('MAIL_SERVER_DNS_AMBIGUOUS_CNAME');
      }
      if (depth === MAX_CNAME_DEPTH) {
        throw policyError('MAIL_SERVER_DNS_CNAME_DEPTH');
      }
      hostname = normalizedCnames[0]!;
    }

    if (addresses.size === 0) throw policyError('MAIL_SERVER_DNS_EMPTY');
    return [...addresses.values()];
  }

  private async resolveOptional<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      const rawCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined;
      const code = typeof rawCode === 'string' ? rawCode : '';
      if (OPTIONAL_DNS_ERRORS.has(code)) return [] as T;
      throw policyError('MAIL_SERVER_DNS_FAILED');
    }
  }
}

function parsePrivateRules(raw: string | undefined): PrivateRule[] {
  if (!raw?.trim()) return [];
  if (Buffer.byteLength(raw, 'utf8') > MAX_POLICY_BYTES) {
    throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
  }
  if (!Array.isArray(value) || value.length > MAX_PRIVATE_RULES) {
    throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
  }

  const rules: PrivateRule[] = [];
  const identities = new Set<string>();
  for (const rawRule of value) {
    if (!isPlainObject(rawRule)) {
      throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
    }
    const allowedKeys = new Set(['hostname', 'purpose', 'port', 'cidrs']);
    if (Object.keys(rawRule).some((key) => !allowedKeys.has(key))) {
      throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
    }
    let hostname: string;
    let purpose: MailServerPurpose;
    let port: number;
    try {
      hostname = canonicalizeMailServerHostname(rawRule.hostname);
      purpose = requirePurpose(rawRule.purpose);
      port = requirePort(rawRule.port);
    } catch {
      throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
    }
    const rawCidrs = rawRule.cidrs;
    if (
      !Array.isArray(rawCidrs) ||
      rawCidrs.length === 0 ||
      rawCidrs.length > MAX_CIDRS_PER_RULE ||
      rawCidrs.some((cidr) => typeof cidr !== 'string')
    ) {
      throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
    }
    const cidrs = (rawCidrs as string[]).map((cidr) => parsePrivateCidr(cidr));
    const identity = `${hostname}\u0000${purpose}\u0000${port}`;
    if (identities.has(identity)) {
      throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
    }
    identities.add(identity);
    rules.push({ hostname, purpose, port, cidrs });
  }
  return rules;
}

function parsePrivateCidr(raw: string): ParsedCidr {
  const match = raw.trim().match(/^([^/]+)\/(\d{1,3})$/);
  if (!match) throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
  const parsed = parseAddress(match[1]!);
  const prefix = Number(match[2]);
  if (
    !parsed ||
    parsed.addressClass !== 'private' ||
    !Number.isInteger(prefix) ||
    prefix < 0 ||
    prefix > (parsed.family === 4 ? 32 : 128)
  ) {
    throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
  }
  const width = parsed.family === 4 ? 32 : 128;
  const network = applyPrefix(parsed.value, prefix, width);
  if (
    network !== parsed.value ||
    !cidrContainedByPrivateRange(parsed.family, network, prefix)
  ) {
    throw policyError('MAIL_SERVER_PRIVATE_POLICY_INVALID');
  }
  return { family: parsed.family, prefix, network };
}

function cidrContainedByPrivateRange(
  family: 4 | 6,
  network: bigint,
  prefix: number,
): boolean {
  const ranges =
    family === 4
      ? [
          cidrLiteral('10.0.0.0', 8),
          cidrLiteral('172.16.0.0', 12),
          cidrLiteral('192.168.0.0', 16),
        ]
      : [cidrLiteral('fc00::', 7)];
  return ranges.some(
    (range) =>
      prefix >= range.prefix &&
      applyPrefix(network, range.prefix, family === 4 ? 32 : 128) ===
        range.network,
  );
}

function addressFallsInside(address: ParsedAddress, cidr: ParsedCidr): boolean {
  return (
    address.family === cidr.family &&
    applyPrefix(address.value, cidr.prefix, address.family === 4 ? 32 : 128) ===
      cidr.network
  );
}

function parseAddress(raw: string): ParsedAddress | null {
  const value = raw.trim().toLowerCase();
  const ipv4 = parseIpv4(value);
  if (ipv4 !== null) {
    return {
      address: formatIpv4(ipv4),
      family: 4,
      value: ipv4,
      addressClass: classifyIpv4(ipv4),
    };
  }
  const ipv6 = parseIpv6(value);
  if (ipv6 === null) return null;
  return {
    address: formatIpv6(ipv6),
    family: 6,
    value: ipv6,
    addressClass: classifyIpv6(ipv6),
  };
}

function parseIpv4(address: string): bigint | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIpv6(address: string): bigint | null {
  if (!address || address.includes('%') || address.includes(':::')) return null;
  const doubleColon = address.indexOf('::');
  if (doubleColon !== -1 && address.indexOf('::', doubleColon + 1) !== -1) {
    return null;
  }

  let expandedAddress = address;
  const ipv4Match = address.match(/(?:^|:)(\d+\.\d+\.\d+\.\d+)$/);
  if (ipv4Match) {
    const ipv4 = parseIpv4(ipv4Match[1]!);
    if (ipv4 === null) return null;
    const high = Number((ipv4 >> 16n) & 0xffffn).toString(16);
    const low = Number(ipv4 & 0xffffn).toString(16);
    expandedAddress = `${address.slice(0, -ipv4Match[1]!.length)}${high}:${low}`;
  }

  const split = expandedAddress.split('::');
  const left = split[0] ? split[0].split(':') : [];
  const right = split.length === 2 && split[1] ? split[1].split(':') : [];
  if ([...left, ...right].some((part) => !/^[0-9a-f]{1,4}$/.test(part))) {
    return null;
  }
  const missing = 8 - left.length - right.length;
  if (
    (split.length === 1 && missing !== 0) ||
    (split.length === 2 && missing < 1)
  ) {
    return null;
  }
  const hextets = [
    ...left,
    ...Array.from({ length: missing }, () => '0'),
    ...right,
  ];
  if (hextets.length !== 8) return null;
  return hextets.reduce(
    (result, hextet) => (result << 16n) | BigInt(`0x${hextet}`),
    0n,
  );
}

function classifyIpv4(value: bigint): 'public' | 'private' | 'blocked' {
  if (
    inCidr(value, '10.0.0.0', 8, 32) ||
    inCidr(value, '172.16.0.0', 12, 32) ||
    inCidr(value, '192.168.0.0', 16, 32)
  ) {
    return 'private';
  }
  if (
    inCidr(value, '0.0.0.0', 8, 32) ||
    inCidr(value, '100.64.0.0', 10, 32) ||
    inCidr(value, '127.0.0.0', 8, 32) ||
    inCidr(value, '169.254.0.0', 16, 32) ||
    inCidr(value, '192.0.0.0', 24, 32) ||
    inCidr(value, '192.0.2.0', 24, 32) ||
    inCidr(value, '192.88.99.0', 24, 32) ||
    inCidr(value, '198.18.0.0', 15, 32) ||
    inCidr(value, '198.51.100.0', 24, 32) ||
    inCidr(value, '203.0.113.0', 24, 32) ||
    inCidr(value, '224.0.0.0', 4, 32) ||
    inCidr(value, '240.0.0.0', 4, 32) ||
    value === parseIpv4('100.100.100.200')
  ) {
    return 'blocked';
  }
  return 'public';
}

function classifyIpv6(value: bigint): 'public' | 'private' | 'blocked' {
  if (value === parseIpv6('fd00:ec2::254')) return 'blocked';
  if (inCidr(value, 'fc00::', 7, 128)) return 'private';
  if (
    value === 0n ||
    value === 1n ||
    inCidr(value, '::', 96, 128) ||
    inCidr(value, '::ffff:0:0', 96, 128) ||
    inCidr(value, '64:ff9b::', 96, 128) ||
    inCidr(value, '64:ff9b:1::', 48, 128) ||
    inCidr(value, '100::', 64, 128) ||
    inCidr(value, '2001::', 32, 128) ||
    inCidr(value, '2001:2::', 48, 128) ||
    inCidr(value, '2001:10::', 28, 128) ||
    inCidr(value, '2001:20::', 28, 128) ||
    inCidr(value, '2001:db8::', 32, 128) ||
    inCidr(value, '2002::', 16, 128) ||
    inCidr(value, 'fe80::', 10, 128) ||
    inCidr(value, 'fec0::', 10, 128) ||
    inCidr(value, 'ff00::', 8, 128)
  ) {
    return 'blocked';
  }
  return 'public';
}

function inCidr(
  value: bigint,
  networkAddress: string,
  prefix: number,
  width: 32 | 128,
): boolean {
  const network =
    width === 32 ? parseIpv4(networkAddress) : parseIpv6(networkAddress);
  return (
    network !== null &&
    applyPrefix(value, prefix, width) === applyPrefix(network, prefix, width)
  );
}

function cidrLiteral(address: string, prefix: number): ParsedCidr {
  const parsed = parseAddress(address);
  if (!parsed) throw new Error('Invalid internal CIDR literal');
  return {
    family: parsed.family,
    prefix,
    network: applyPrefix(parsed.value, prefix, parsed.family === 4 ? 32 : 128),
  };
}

function applyPrefix(value: bigint, prefix: number, width: number): bigint {
  if (prefix === 0) return 0n;
  const shift = BigInt(width - prefix);
  return (value >> shift) << shift;
}

function compareAddresses(left: ParsedAddress, right: ParsedAddress): number {
  if (left.family !== right.family) return left.family - right.family;
  return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
}

function formatIpv4(value: bigint): string {
  return [24n, 16n, 8n, 0n]
    .map((shift) => Number((value >> shift) & 0xffn))
    .join('.');
}

function formatIpv6(value: bigint): string {
  const hextets = Array.from({ length: 8 }, (_, index) =>
    Number((value >> BigInt((7 - index) * 16)) & 0xffffn),
  );
  let bestStart = -1;
  let bestLength = 0;
  for (let index = 0; index < hextets.length; ) {
    if (hextets[index] !== 0) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < hextets.length && hextets[end] === 0) end += 1;
    if (end - index > bestLength && end - index >= 2) {
      bestStart = index;
      bestLength = end - index;
    }
    index = end;
  }
  if (bestStart === -1) {
    return hextets.map((hextet) => hextet.toString(16)).join(':');
  }
  const left = hextets
    .slice(0, bestStart)
    .map((hextet) => hextet.toString(16))
    .join(':');
  const right = hextets
    .slice(bestStart + bestLength)
    .map((hextet) => hextet.toString(16))
    .join(':');
  return `${left}::${right}`;
}

/** Canonical DNS identity shared by policy checks and persisted connector keys. */
export function canonicalizeMailServerHostname(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw policyError('MAIL_SERVER_HOSTNAME_INVALID');
  }
  const withoutTrailingDot = raw.trim().toLowerCase().replace(/\.$/, '');
  const hostname = domainToASCII(withoutTrailingDot).toLowerCase();
  const labels = hostname.split('.');
  if (
    !hostname ||
    isIP(hostname) !== 0 ||
    hostname.length > 253 ||
    labels.length < 2 ||
    labels.some(
      (label) =>
        !label ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
    )
  ) {
    throw policyError('MAIL_SERVER_HOSTNAME_INVALID');
  }
  assertHostnameNotMetadata(hostname);
  return hostname;
}

function assertHostnameNotMetadata(hostname: string): void {
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    METADATA_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.metadata.google.internal')
  ) {
    throw policyError('MAIL_SERVER_ADDRESS_BLOCKED');
  }
}

function requirePort(raw: unknown): number {
  if (!Number.isInteger(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw policyError('MAIL_SERVER_PORT_INVALID');
  }
  return Number(raw);
}

function requirePurpose(raw: unknown): MailServerPurpose {
  if (typeof raw !== 'string' || !PURPOSE_SET.has(raw)) {
    throw policyError('MAIL_SERVER_PURPOSE_INVALID');
  }
  return raw as MailServerPurpose;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function policyError(
  code: MailServerNetworkPolicyErrorCode,
): MailServerNetworkPolicyError {
  return new MailServerNetworkPolicyError(code);
}
