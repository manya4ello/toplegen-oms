import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { DocumentArtifactService } from './document-artifact.service';
import { artifactMutation, artifactPrepare } from './document-artifact.dto';
import type { AuthUser } from '../auth/auth.types';

describe('reviewed document artifact boundary', () => {
  const tenantId = randomUUID(), sourceId = randomUUID(), companyId = randomUUID(), attachmentId = randomUUID();
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['balances.write', 'companies.read'] };
  const updatedAt = new Date('2026-10-23T10:00:00.000Z');
  const row = () => ({ id: sourceId, tenantId, status: 'issued', companyId, companyName: 'Customer', entityType: null, entityId: null, entityNo: null,
    provider: 'synthetic', externalId: 'provider-id', docNo: 'INV-1', docType: 'tax_invoice', currencyCode: 'ILS', totalAmount: new Prisma.Decimal('12.34'),
    vatAmount: new Prisma.Decimal('2.34'), issuedAt: updatedAt, updatedAt });
  function fixture() {
    const fiscal = row();
    const db = { connectionEnabled: true, fiscalDocument: { findFirst: jest.fn(async () => fiscal) },
      crmCompany: { findFirst: jest.fn(async () => ({ id: companyId, displayName: 'Customer', managerUserId: actor.id })) },
      docPublishedArtifact: { findFirst: jest.fn(async () => null) }, salesOrder: { findFirst: jest.fn(async () => null) } };
    Object.assign(db, { $queryRaw: jest.fn(async () => []), $transaction: async (fn: (client: typeof db) => unknown) => fn(db) });
    const attachments = { assertDocumentParentRead: jest.fn(async () => undefined), readPublishedDocumentBinary: jest.fn(async () => ({ attachmentId, contentHash: 'a'.repeat(64), fileSize: 100, fileName: 'invoice.pdf' })) };
    const service = new DocumentArtifactService(db as never, { getTenantId: () => tenantId } as never, attachments as never, {} as never);
    return { fiscal, db, attachments, service };
  }
  it('strictly requires explicit confirmation and rejects unknown client authority fields', () => {
    const body = { operationId: randomUUID(), expectedRevision: 0, sourceUpdatedAt: updatedAt.toISOString(), sourceFingerprint: 'a'.repeat(64), confirmed: true,
      attachmentId, attachmentHash: 'a'.repeat(64), attachmentSize: 100 };
    expect(artifactMutation(body, true)).toEqual(body);
    expect(artifactMutation({ ...body, operationId: body.operationId.toUpperCase(), attachmentId: attachmentId.toUpperCase() }, true)).toEqual(body);
    for (const invalid of [{ ...body, confirmed: false }, { ...body, tenantId }, { ...body, expectedRevision: -1 }, { ...body, attachmentSize: 0 }, { ...body, sourceUpdatedAt: 'today' }, { ...body, attachmentHash: 'bad' }])
      expect(() => artifactMutation(invalid, true)).toThrow();
    expect(() => artifactPrepare({ attachmentId, url: 'https://example.invalid' })).toThrow();
  });
  it('prepares the exact server-derived bytes and recipient without publishing', async () => {
    const { service, attachments } = fixture();
    const result = await service.prepare('fiscal_document', sourceId, { attachmentId }, actor);
    expect(result.confirmation).toMatchObject({ expectedRevision: 0, attachmentHash: 'a'.repeat(64), attachmentSize: 100 });
    expect(result.source).toMatchObject({ companyId, parentId: companyId, totalAmount: '12.34', vatAmount: '2.34' });
    expect(attachments.readPublishedDocumentBinary).toHaveBeenCalledWith(expect.objectContaining({ entityType: 'company', entityId: companyId, tenantId, reviewUnhashed: true }), actor, expect.anything());
  });
  it.each(['docNo', 'docType', 'provider', 'externalId', 'companyName', 'currencyCode', 'entityNo'] as const)('pins fiscal %s identity', async field => {
    const { service, fiscal } = fixture();
    const before = await service.read('fiscal_document', sourceId, actor);
    Object.assign(fiscal, { [field]: 'changed' });
    const after = await service.read('fiscal_document', sourceId, actor);
    expect(after.source.fingerprint).not.toBe(before.source.fingerprint);
  });
  it('pins exact monetary and date identity but ignores unrelated updatedAt for delivery fingerprint', async () => {
    const { service, fiscal } = fixture();
    const before = await service.read('fiscal_document', sourceId, actor);
    fiscal.updatedAt = new Date('2026-10-24T10:00:00Z');
    expect((await service.read('fiscal_document', sourceId, actor)).source.fingerprint).toBe(before.source.fingerprint);
    fiscal.totalAmount = new Prisma.Decimal('12.35');
    expect((await service.read('fiscal_document', sourceId, actor)).source.fingerprint).not.toBe(before.source.fingerprint);
  });
  it.each([{ status: 'cancelled' }, { companyId: null }, { entityType: 'sales_order' }, { entityId: randomUUID() }, { entityType: 'quotation', entityId: randomUUID() }])('rejects ineligible or partial fiscal tuples %j', async patch => {
    const { service, fiscal } = fixture(); Object.assign(fiscal, patch);
    await expect(service.read('fiscal_document', sourceId, actor)).rejects.toMatchObject({ status: 404 });
  });
  it('rejects insufficient native permission and wrong tenant before candidates', async () => {
    const { service, attachments } = fixture();
    await expect(service.prepare('fiscal_document', sourceId, { attachmentId }, { ...actor, permissions: ['dashboard.read'] })).rejects.toMatchObject({ status: 403 });
    await expect(service.prepare('fiscal_document', sourceId, { attachmentId }, { ...actor, tenantId: randomUUID() })).rejects.toMatchObject({ status: 404 });
    expect(attachments.readPublishedDocumentBinary).not.toHaveBeenCalled();
  });
});
