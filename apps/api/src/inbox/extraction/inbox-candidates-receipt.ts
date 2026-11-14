import { createHash } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../../auth/auth.types';
import { companyVisibilityWhere } from '../../companies/company-visibility';
import type { EmailExtractionPolicySnapshot } from '../../settings/email-extraction-settings.service';
import { parseSenderMailbox } from './company-matcher.service';
import type { InboxCandidateRerankOutcome } from './inbox-candidate-rerank.provider';
import type { SenderMatchingReceipt } from './inbox-candidates.types';

export const INBOX_MATCHER_VERSION = 'inbox-candidates-v1';
export interface InboxMatchingReceipt {
  schemaVersion: 1;
  matcherVersion: string;
  policy: Pick<EmailExtractionPolicySnapshot, 'revision' | 'policyHash' | 'patternsHash' | 'confidenceThreshold'> | null;
  policyStatus: 'applied' | 'unavailable';
  sender: SenderMatchingReceipt;
  rerank: InboxCandidateRerankOutcome | { status: 'not_requested' | 'skipped'; reason: string | null };
}
export function senderMetadataHash(sender: string | null | undefined): string {
  return createHash('sha256').update(sender ?? '').digest('hex');
}
export function appliedPolicy(policy: EmailExtractionPolicySnapshot | null): InboxMatchingReceipt['policy'] {
  if (!policy) return null;
  const { revision, policyHash, patternsHash, confidenceThreshold } = policy;
  return { revision, policyHash, patternsHash, confidenceThreshold };
}
export function readMatchingReceipt(value: Prisma.JsonValue | null): InboxMatchingReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const matching = value.matching;
  if (!matching || typeof matching !== 'object' || Array.isArray(matching) || matching.schemaVersion !== 1 ||
      typeof matching.matcherVersion !== 'string') return null;
  return matching as unknown as InboxMatchingReceipt;
}
export function matchingStaleness(receipt: InboxMatchingReceipt | null, current: EmailExtractionPolicySnapshot | null) {
  const reasons: string[] = [];
  if (!receipt) reasons.push('matching_metadata_missing');
  else {
    if (receipt.matcherVersion !== INBOX_MATCHER_VERSION) reasons.push('matcher_version_changed');
    if (!receipt.policy) reasons.push('applied_policy_unavailable');
    else if (current && receipt.policy.policyHash !== current.policyHash) reasons.push('policy_changed');
  }
  if (!current) reasons.push('current_policy_unavailable');
  return { status: reasons.length ? 'stale' as const : 'current' as const, reasons };
}

/** Saved reads check only the captured IDs/evidence; they never discover or rerank. */
export async function projectSenderReceipt(
  receipt: SenderMatchingReceipt | undefined,
  senderText: string | null | undefined,
  actor: AuthUser,
  db: Pick<Prisma.TransactionClient, 'crmCompany' | 'crmContact' | 'crmCompanyChannel'>,
) {
  const unavailable = (reason: string) => ({ schemaVersion: 1 as const, status: 'unavailable' as const, reason });
  if (!actor.permissions.includes('companies.read'))
    return { schemaVersion: 1 as const, status: 'not_evaluated' as const, reason: 'companies_permission_required' };
  if (!receipt) return unavailable('matching_metadata_missing');
  if (receipt.senderHash !== senderMetadataHash(senderText)) return unavailable('sender_changed');
  if (receipt.status === 'not_evaluated')
    return { schemaVersion: 1 as const, status: receipt.status, reason: receipt.reason };
  if (!Array.isArray(receipt.candidates) || receipt.candidates.length > 5) return unavailable('matching_metadata_invalid');
  const mailbox = parseSenderMailbox(senderText);
  if (!mailbox) return unavailable('invalid_sender_mailbox');
  const candidates: typeof receipt.candidates = [];
  let evidenceChanged = false;
  const domains = [...new Set([mailbox.domain, domainToUnicode(mailbox.domain)])];
  const emailPredicate = (field: 'email' | 'externalId') => ({ OR: domains.map((domain) => ({
    [field]: receipt.method === 'exact'
      ? { equals: `${mailbox.address.slice(0, mailbox.address.lastIndexOf('@'))}@${domain}`, mode: 'insensitive' as const }
      : { endsWith: `@${domain}`, mode: 'insensitive' as const },
  })) });
  for (const saved of receipt.candidates) {
    const companyWhere = { id: saved.companyId, tenantId: actor.tenantId, isActive: true, ...companyVisibilityWhere(actor) };
    const company = await db.crmCompany.findFirst({ where: companyWhere, select: { id: true, displayName: true } });
    if (!company) continue;
    const sameIdentity = (email: string | null) => {
      const current = parseSenderMailbox(email);
      return current && (receipt.method === 'exact' ? current.address === mailbox.address : current.domain === mailbox.domain);
    };
    // ID-constrained parent/evidence checks also protect contact rows without tenantId.
    const contacts = saved.matchedBy.some((by) => by === 'contact_email' || by === 'contact_domain') &&
      (receipt.method === 'domain' || saved.contactId)
      ? await db.crmContact.findMany({
      where: { company: companyWhere, companyId: company.id, isActive: true,
        ...(saved.contactId ? { id: saved.contactId } : {}), ...emailPredicate('email') },
      select: { id: true, fullName: true, email: true }, take: 100, orderBy: { id: 'asc' },
      }) : [];
    const contact = contacts.find((row) => sameIdentity(row.email));
    const channels = saved.matchedBy.some((by) => by === 'company_email' || by === 'company_domain')
      ? await db.crmCompanyChannel.findMany({
        where: { tenantId: actor.tenantId, company: companyWhere, companyId: company.id, isActive: true, platform: 'email', ...emailPredicate('externalId') },
        select: { externalId: true }, take: 100, orderBy: { id: 'asc' },
      }) : [];
    const channel = channels.some((row) => sameIdentity(row.externalId));
    const matchedBy = saved.matchedBy.filter((by) => by.startsWith('contact_') ? Boolean(contact) : channel);
    if (!matchedBy.length || (saved.contactId && !contact)) continue;
    if (matchedBy.length !== saved.matchedBy.length) evidenceChanged = true;
    candidates.push({ ...saved, companyDisplayName: company.displayName,
      contactName: saved.contactId ? contact!.fullName : null,
      email: saved.contactId ? parseSenderMailbox(contact!.email)!.address : null,
      matchedBy,
    });
  }
  const changed = evidenceChanged || candidates.length !== receipt.candidates.length;
  // The saved IDs cannot reauthorize omitted scan rows. Public projection
  // exposes current evidence and generic uncertainty, never historical counts.
  return { schemaVersion: 1 as const, status: changed || receipt.truncated ? 'unknown' as const : receipt.status,
    reason: changed ? 'current_crm_changed' : receipt.truncated ? 'sender_coverage_incomplete' : receipt.reason,
    method: receipt.method, candidates };
}
