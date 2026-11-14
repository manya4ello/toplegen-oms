import { ForbiddenException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { domainToASCII, domainToUnicode } from 'node:url';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../../auth/auth.types';
import { companyVisibilityWhere } from '../../companies/company-visibility';
import { TenantContextService } from '../../common/tenant-context.service';
import { PrismaService } from '../../database/prisma.service';
import type {
  SenderCandidate,
  SenderMatchingReceipt,
} from './inbox-candidates.types';

/** Admitted message metadata only. No signatures, name resemblance or address inference. */
export function parseSenderMailbox(
  senderText: string | null | undefined,
): { address: string; domain: string } | null {
  const value = senderText?.trim();
  if (!value || /[\r\n]/.test(value)) return null;
  const angle = /^([^<>]+)<([^<>]+)>$/.exec(value);
  if (angle) {
    const display = angle[1]!.trim();
    const validDisplay = display.startsWith('"')
      ? /^"(?:[^"\\]|\\["\\])*"$/u.test(display)
      : /^[^"@,;:<>\\]+$/u.test(display);
    if (!display || !validDisplay) return null;
  }
  const address = (angle ? angle[2]! : value).trim().toLowerCase();
  const match =
    /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@([^\s@<>,;]+)$/.exec(
      address,
    );
  if (!match || match[1]!.length > 64) return null;
  const rawDomain = match[2]!;
  // domainToASCII uses URL host parsing, which otherwise discards paths,
  // queries/fragments and decodes percent forms into a different CRM identity.
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(rawDomain)) return null;
  const domain = domainToASCII(rawDomain);
  if (
    !domain ||
    (/^[\x00-\x7f]+$/.test(rawDomain) && domain !== rawDomain) ||
    domain.length > 253 ||
    domain
      .split('.')
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return null;
  const normalized = `${match[1]}@${domain}`;
  return normalized.length <= 254 ? { address: normalized, domain } : null;
}

@Injectable()
export class CompanyMatcherService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async matchSender(
    senderText: string | null | undefined,
    actor: AuthUser,
  ): Promise<SenderMatchingReceipt> {
    if (actor.tenantId !== this.tenantContext.getTenantId())
      throw new ForbiddenException('Matching actor differs from active tenant');
    const base = {
      schemaVersion: 1 as const,
      senderHash: createHash('sha256')
        .update(senderText ?? '')
        .digest('hex'),
    };
    if (!actor.permissions.includes('companies.read'))
      return {
        ...base,
        status: 'not_evaluated',
        reason: 'companies_permission_required',
      };
    const empty = (reason: string): SenderMatchingReceipt => ({
      ...base,
      status: 'unknown',
      reason,
      method: null,
      candidates: [],
      truncated: false,
      retrievedRows: 0,
    });
    const mailbox = parseSenderMailbox(senderText);
    if (!mailbox) return empty('invalid_sender_mailbox');
    if (!this.prisma.connectionEnabled) return empty('database_unavailable');
    const deadline = Date.now() + 3_000;
    const company = {
      tenantId: actor.tenantId,
      isActive: true,
      ...companyVisibilityWhere(actor),
    };
    const domains = [
      ...new Set([mailbox.domain, domainToUnicode(mailbox.domain)]),
    ];
    const localPart = mailbox.address.slice(
      0,
      mailbox.address.lastIndexOf('@'),
    );
    const addresses = domains.map((domain) => `${localPart}@${domain}`);
    let retrievedRows = 0;
    for (const method of ['exact', 'domain'] as const) {
      const predicate = (field: 'email' | 'externalId') => {
        if (method === 'exact')
          return {
            [field]:
              domains.length === 1
                ? { equals: mailbox.address, mode: 'insensitive' as const }
                : { in: addresses, mode: 'insensitive' as const },
          };
        const domainFilters = domains.map((domain) => ({
          [field]: { endsWith: `@${domain}`, mode: 'insensitive' as const },
        }));
        return domains.length === 1 ? domainFilters[0]! : { OR: domainFilters };
      };
      try {
        const contacts = await this.read(deadline, (tx) =>
          tx.crmContact.findMany({
            where: { isActive: true, company, ...predicate('email') },
            select: {
              id: true,
              fullName: true,
              email: true,
              companyId: true,
              company: { select: { id: true, displayName: true } },
            },
            orderBy: { id: 'asc' },
            take: 100,
          }),
        );
        const remaining = 100 - contacts.length;
        const channels = remaining
          ? await this.read(deadline, (tx) =>
              tx.crmCompanyChannel.findMany({
                where: {
                  tenantId: actor.tenantId,
                  isActive: true,
                  platform: 'email',
                  company,
                  ...predicate('externalId'),
                },
                select: {
                  id: true,
                  externalId: true,
                  companyId: true,
                  company: { select: { id: true, displayName: true } },
                },
                orderBy: { id: 'asc' },
                take: remaining,
              }),
            )
          : [];
        const stageRows = contacts.length + channels.length;
        retrievedRows += stageRows;
        const expired = Date.now() >= deadline;
        const truncated = stageRows === 100 || expired;
        const found: SenderCandidate[] = [];
        for (const contact of contacts) {
          const address = parseSenderMailbox(contact.email);
          if (
            !address ||
            (method === 'exact'
              ? address.address !== mailbox.address
              : address.domain !== mailbox.domain)
          )
            continue;
          found.push({
            companyId: contact.company.id,
            companyDisplayName: contact.company.displayName,
            contactId: method === 'exact' ? contact.id : null,
            contactName: method === 'exact' ? contact.fullName : null,
            email: method === 'exact' ? address.address : null,
            matchedBy: [
              method === 'exact' ? 'contact_email' : 'contact_domain',
            ],
          });
        }
        for (const channel of channels) {
          const address = parseSenderMailbox(channel.externalId);
          if (
            !address ||
            (method === 'exact'
              ? address.address !== mailbox.address
              : address.domain !== mailbox.domain)
          )
            continue;
          found.push({
            companyId: channel.company.id,
            companyDisplayName: channel.company.displayName,
            contactId: null,
            contactName: null,
            email: null,
            matchedBy: [
              method === 'exact' ? 'company_email' : 'company_domain',
            ],
          });
        }
        // Collapse repeated company evidence, retaining every distinct exact contact ID.
        const candidates: SenderCandidate[] = [];
        for (const entry of found) {
          const existing = candidates.find(
            (candidate) =>
              candidate.companyId === entry.companyId &&
              (candidate.contactId === entry.contactId ||
                entry.contactId === null),
          );
          if (existing)
            existing.matchedBy = [
              ...new Set([...existing.matchedBy, ...entry.matchedBy]),
            ];
          else candidates.push(entry);
        }
        candidates.sort(
          (a, b) =>
            a.companyId.localeCompare(b.companyId) ||
            (a.contactId ?? '').localeCompare(b.contactId ?? ''),
        );
        if (candidates.length || truncated) {
          const ambiguous =
            truncated ||
            new Set(candidates.map((candidate) => candidate.companyId)).size >
              1 ||
            candidates.filter((candidate) => candidate.contactId !== null)
              .length > 1;
          return {
            ...base,
            status: ambiguous ? 'ambiguous' : 'matched',
            method,
            reason: expired
              ? 'retrieval_budget'
              : truncated
                ? 'sender_scan_limit'
                : ambiguous
                  ? 'multiple_canonical_candidates'
                  : null,
            candidates: candidates.slice(0, 5),
            truncated: truncated || candidates.length > 5,
            retrievedRows,
          };
        }
      } catch (error) {
        const value = error as {
          code?: string;
          meta?: { code?: string };
          message?: string;
        };
        const timeout =
          value?.code === 'P2028' ||
          value?.meta?.code === '57014' ||
          /statement timeout|transaction.*timed out/i.test(
            value?.message ?? '',
          );
        return {
          ...base,
          status: 'unknown',
          method,
          reason:
            value?.message === 'retrieval budget expired'
              ? 'retrieval_budget'
              : timeout
                ? 'query_timeout'
                : 'database_unavailable',
          candidates: [],
          truncated: true,
          retrievedRows,
        };
      }
    }
    return {
      ...base,
      status: 'not_found',
      reason: null,
      method: 'domain',
      candidates: [],
      truncated: false,
      retrievedRows,
    };
  }

  private async read<T>(
    deadline: number,
    query: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('retrieval budget expired');
    return this.prisma.$transaction(
      async (tx) => {
        const acquiredRemaining = deadline - Date.now();
        if (acquiredRemaining <= 0) throw new Error('retrieval budget expired');
        await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(Math.min(1_000, acquiredRemaining))}, true)`;
        if (Date.now() >= deadline) throw new Error('retrieval budget expired');
        return query(tx);
      },
      {
        maxWait: Math.min(1_000, remaining),
        timeout: Math.min(1_100, remaining),
      },
    );
  }
}
