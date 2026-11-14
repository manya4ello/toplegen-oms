import { loadEmailDraftContext, parseEmailDraftInput } from './email-draft-context';
import { createHash } from 'node:crypto';
import { stableStringify } from '../common/idempotency.service';
const input = { entityType: 'rfq', entityId: '11111111-1111-4111-8111-111111111111', recipient: 'synthetic@example.test', senderIdentityId: 'sender', lang: 'en', intent: 'reply', tone: 'neutral', persona: 'sales' } as const;
describe('email draft source boundary', () => {
  it.each([null, undefined])('rejects explicit unlinked quotation recipient (%j) despite linked legacy header', async companyId => {
    const revision = { revisionId: 'rev-1', revisionNo: 1, participants: { quoteRecipient: { companyId, name: 'Explicit recipient' } }, lines: [] };
    const contact = jest.fn().mockResolvedValue({ id: 'legacy-contact' });
    const db = { salesQuotation: { findFirst: jest.fn().mockResolvedValue({ quotationNo: 'Q-1', currentRevisionNo: 1, requesterCompanyId: 'legacy-company', revisionsJson: [revision] }) }, crmContact: { findFirst: contact } };
    const proof = { revisionId: revision.revisionId, revisionNo: 1, revisionSnapshotHash: createHash('sha256').update(stableStringify(revision)).digest('hex') };
    await expect(loadEmailDraftContext(db as never, { tenantId: 't', permissions: ['quotation.read'] } as never, { ...input, ...proof, entityType: 'quotation' })).rejects.toThrow('Recipient is not a contact');
    expect(contact).not.toHaveBeenCalled();
  });
  it('rejects unknown entities and client supplied context', () => {
    expect(() => parseEmailDraftInput({ ...input, entityType: 'user' })).toThrow(); expect(() => parseEmailDraftInput({ ...input, context: 'injected' })).toThrow();
  });
  it('denies missing source rights before reading', async () => {
    const findFirst = jest.fn(); await expect(loadEmailDraftContext({ salesRfq: { findFirst } } as never, { tenantId: 't', permissions: [] } as never, input)).rejects.toThrow(); expect(findFirst).not.toHaveBeenCalled();
  });
  it('scopes RFQ and truncates 13 lines without spreading internal fields', async () => {
    const findFirst = jest.fn().mockResolvedValue({ rfqNo: 'R', status: 'new', updatedAt: new Date(), targetResponseAt: null, notes: 'SECRET', lines: Array.from({ length: 13 }, () => ({ requestedText: 'x'.repeat(241), quantity: 1, uomCode: 'pcs', cost: 'SECRET' })) });
    const result = await loadEmailDraftContext({ salesRfq: { findFirst } } as never, { tenantId: 't', permissions: ['rfq.read'] } as never, input);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: input.entityId, tenantId: 't' } })); expect(result.contextTruncated).toBe(true); expect(result.text).not.toContain('SECRET'); expect(JSON.parse(result.text).facts.lines).toHaveLength(12);
  });
  it('does not replace missing entity with generic success', async () => {
    await expect(loadEmailDraftContext({ claim: { findFirst: jest.fn().mockResolvedValue(null) } } as never, { tenantId: 't', permissions: ['claim.read'] } as never, { ...input, entityType: 'claim' })).rejects.toThrow('Claim not found');
  });
});
