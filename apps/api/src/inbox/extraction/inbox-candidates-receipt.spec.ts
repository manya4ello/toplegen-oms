import type { AuthUser } from '../../auth/auth.types';
import type { SenderMatchingReceipt } from './inbox-candidates.types';
import { appliedPolicy, INBOX_MATCHER_VERSION, matchingStaleness, projectSenderReceipt, readMatchingReceipt, senderMetadataHash, type InboxMatchingReceipt } from './inbox-candidates-receipt';
jest.mock('../../database/prisma.service', () => ({ PrismaService: class {} }));

const actor = { id: 'manager', tenantId: 'tenant', roles: ['sales_manager'], permissions: ['companies.read'] } as AuthUser;
const policy = { schemaVersion: 1 as const, revision: 1, policyHash: 'a'.repeat(64), patternsHash: 'b'.repeat(64), confidenceThreshold: 0.8, falseSkuPatterns: ['private-pattern'] };
function fixture() {
  let visible = true, active = true;
  const company = { id: 'company', displayName: 'Current name' };
  const contact = { id: 'contact', fullName: 'Current contact', email: 'buyer@example.com' };
  const db = {
    crmCompany: { findFirst: jest.fn().mockImplementation(async () => visible ? company : null) },
    crmContact: { findMany: jest.fn().mockImplementation(async () => active ? [contact] : []) },
    crmCompanyChannel: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const sender: SenderMatchingReceipt = { schemaVersion: 1, senderHash: senderMetadataHash('buyer@example.com'), status: 'matched', reason: null, method: 'exact', truncated: false, retrievedRows: 1,
    candidates: [{ companyId: 'company', companyDisplayName: 'Old company', contactId: 'contact', contactName: 'Old contact', email: 'buyer@example.com', matchedBy: ['contact_email'] }] };
  return { db, sender, company, contact, hide: () => { visible = false; }, deactivate: () => { active = false; } };
}
describe('saved advisory matching receipts', () => {
  it('U4 filtered administrator receipt never discloses original hidden-row saturation', async () => {
    const f = fixture();
    f.sender.truncated = true;
    f.sender.retrievedRows = 100;
    f.sender.candidates = Array.from({ length: 5 }, (_, i) => ({ ...f.sender.candidates[0]!, companyId: `company-${i}`, contactId: `contact-${i}` }));
    f.db.crmCompany.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => where.id === 'company-0' ? { ...f.company, id: where.id } : null);
    f.db.crmContact.findMany.mockResolvedValue([{ ...f.contact, id: 'contact-0' }]);
    const projected = await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never);
    expect(projected).toMatchObject({ status: 'unknown', reason: 'current_crm_changed', candidates: [{ companyId: 'company-0', contactId: 'contact-0' }] });
    expect(projected.candidates).toHaveLength(1);
    expect(projected).not.toHaveProperty('truncated');
    expect(projected).not.toHaveProperty('retrievedRows');
  });
  it('U4 restricted reader cannot inherit administrator saturation beyond the saved five IDs', async () => {
    const f = fixture();
    f.sender.truncated = true;
    f.sender.retrievedRows = 100;
    f.sender.candidates = Array.from({ length: 5 }, (_, i) => ({ ...f.sender.candidates[0]!, companyId: `company-${i}`, contactId: `contact-${i}` }));
    f.db.crmCompany.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({ ...f.company, id: where.id }));
    f.db.crmContact.findMany.mockImplementation(async ({ where }: { where: { id: string } }) => [{ ...f.contact, id: where.id }]);
    const projected = await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never);
    expect(projected.candidates).toHaveLength(5);
    expect(projected).not.toHaveProperty('truncated');
    expect(projected).not.toHaveProperty('retrievedRows');
  });
  it('U4 saved saturated scans expose generic uncertainty even to an administrator without rediscovery', async () => {
    const f = fixture();
    f.sender.truncated = true;
    f.sender.retrievedRows = 100;
    f.sender.reason = 'sender_scan_limit';
    const projected = await projectSenderReceipt(f.sender, 'buyer@example.com', { ...actor, roles: ['system_admin'] }, f.db as never);
    expect(projected).toMatchObject({ status: 'unknown', reason: 'sender_coverage_incomplete' });
    expect(projected).not.toHaveProperty('truncated');
    expect(projected).not.toHaveProperty('retrievedRows');
  });
  it('projects current canonical labels and retains exact IDs without discovery', async () => {
    const f = fixture();
    expect(await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never)).toMatchObject({ status: 'matched', candidates: [{ companyId: 'company', companyDisplayName: 'Current name', contactId: 'contact', contactName: 'Current contact' }] });
    expect(f.db.crmCompany.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: 'tenant', id: 'company', managerUserId: 'manager', isActive: true }) }));
  });
  it.each(['permission', 'sender', 'not_evaluated'] as const)('discloses no IDs/names/counts and makes zero CRM reads for %s', async (reason) => {
    const f = fixture();
    const reader = reason === 'permission' ? { ...actor, permissions: [] } : actor;
    const receipt = reason === 'not_evaluated' ? { schemaVersion: 1 as const, senderHash: f.sender.senderHash, status: 'not_evaluated' as const, reason: 'companies_permission_required' as const } : f.sender;
    const result = await projectSenderReceipt(receipt, reason === 'sender' ? 'other@example.com' : 'buyer@example.com', reader, f.db as never);
    expect(JSON.stringify(result)).not.toMatch(/companyId|contactId|Current|Old|retrievedRows|truncated|candidates/);
    expect(f.db.crmCompany.findFirst).not.toHaveBeenCalled();
    expect(f.db.crmContact.findMany).not.toHaveBeenCalled();
  });
  it.each(['company', 'contact', 'email'] as const)('removes saved CRM evidence after current %s changes without creating a winner', async (change) => {
    const f = fixture();
    if (change === 'company') f.hide();
    if (change === 'contact') f.deactivate();
    if (change === 'email') f.contact.email = 'different@example.com';
    expect(await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never)).toEqual({ schemaVersion: 1, status: 'unknown', reason: 'current_crm_changed', method: 'exact', candidates: [] });
  });
  it.each(['exact', 'domain'] as const)('never substitutes a new contact for lost saved %s company-channel evidence', async (method) => {
    const f = fixture();
    f.sender = { ...f.sender, method, candidates: [{ ...f.sender.candidates[0]!, contactId: null, contactName: null, email: null, matchedBy: [method === 'exact' ? 'company_email' : 'company_domain'] }] };
    // The original channel is inactive; an unrelated current contact now matches.
    expect(await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never)).toEqual({ schemaVersion: 1, status: 'unknown', reason: 'current_crm_changed', method, candidates: [] });
    expect(f.db.crmContact.findMany).not.toHaveBeenCalled();
  });
  it('revalidates a surviving saved channel without discovering contact evidence', async () => {
    const f = fixture();
    f.sender.candidates = [{ ...f.sender.candidates[0]!, contactId: null, contactName: null, email: null, matchedBy: ['company_email'] }];
    f.db.crmCompanyChannel.findMany.mockResolvedValue([{ externalId: 'buyer@example.com' }]);
    expect(await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never)).toMatchObject({ status: 'matched', candidates: [{ companyId: 'company', contactId: null, contactName: null, email: null, matchedBy: ['company_email'] }] });
    expect(f.db.crmContact.findMany).not.toHaveBeenCalled();
  });
  it('never exposes a domain contact or silently upgrades a saved ambiguous proposal', async () => {
    const f = fixture();
    f.sender = { ...f.sender, status: 'ambiguous', method: 'domain', candidates: [{ ...f.sender.candidates[0]!, contactId: null, contactName: null, email: null, matchedBy: ['contact_domain'] }] };
    expect(await projectSenderReceipt(f.sender, 'buyer@example.com', actor, f.db as never)).toMatchObject({ status: 'ambiguous', candidates: [{ contactId: null, contactName: null, email: null }] });
  });
  it('keeps applied policy snapshots private and distinguishes missing/matcher/policy staleness', () => {
    const receipt: InboxMatchingReceipt = { schemaVersion: 1, matcherVersion: INBOX_MATCHER_VERSION, policy: appliedPolicy(policy), policyStatus: 'applied', sender: fixture().sender, rerank: { status: 'not_requested', reason: null } };
    expect(JSON.stringify(receipt)).not.toContain('private-pattern');
    expect(readMatchingReceipt({ matching: receipt } as never)).toEqual(receipt);
    expect(readMatchingReceipt(null)).toBeNull();
    expect(matchingStaleness(receipt, policy)).toEqual({ status: 'current', reasons: [] });
    expect(matchingStaleness({ ...receipt, matcherVersion: 'previous' }, { ...policy, policyHash: 'c'.repeat(64) })).toEqual({ status: 'stale', reasons: ['matcher_version_changed', 'policy_changed'] });
    expect(matchingStaleness(null, null).reasons).toEqual(['matching_metadata_missing', 'current_policy_unavailable']);
  });
});
