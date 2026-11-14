import { ForbiddenException } from '@nestjs/common';
import { PublicDocumentArtifactsController } from './public-document-artifacts.controller';
import { ApiContractController } from '../auth/api-contract.controller';
import { artifactPublishSchema, artifactUnpublishSchema } from '../auth/document-artifact-api-contract';
import { artifactMutation } from '../documents/document-artifact.dto';
import type { AuthUser } from '../auth/auth.types';
describe('FEAT106 public artifact boundary', () => {
  const actor: AuthUser = { id: 'actor', tenantId: 'tenant', login: 'synthetic', displayName: 'Synthetic', roles: [], permissions: [] };
  const service = { list: jest.fn(), read: jest.fn(), candidates: jest.fn(), prepare: jest.fn(), mutate: jest.fn() };
  const controller = new PublicDocumentArtifactsController(service as never);
  beforeEach(() => jest.clearAllMocks());
  // Every route, and specifically the employee-only refusal: these routes carry no permission of
  // their own, so this check is their only boundary. Each portal marker is tried on its own.
  it.each([
    { portalRole: 'customer' }, { portalCompanyId: 'company' }, { roles: ['portal'] },
  ])('denies portal principals (%o) before native methods', (marker) => {
    const portal = { ...actor, ...marker } as AuthUser;
    const calls = [
      () => controller.list('fiscal_document', {}, portal),
      () => controller.read('fiscal_document', 'id', {}, portal),
      () => controller.candidates('fiscal_document', 'id', {}, portal),
      () => controller.prepare('fiscal_document', 'id', {}, portal),
      () => controller.confirm('fiscal_document', 'id', {}, portal),
      () => controller.unpublish('fiscal_document', 'id', {}, portal),
    ];
    for (const call of calls) expect(call).toThrow(ForbiddenException);
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });
  it('rejects unknown and repeated query keys', () => {
    expect(() => controller.read('linked_document', 'id', { operationId: ['a', 'b'] }, actor)).toThrow();
    expect(() => controller.candidates('linked_document', 'id', { ignored: true }, actor)).toThrow();
    expect(service.read).not.toHaveBeenCalled(); expect(service.candidates).not.toHaveBeenCalled();
  });
  it('documents strict request parity with native parser and explicit outputs', () => {
    const input = { operationId: '00000000-0000-0000-0000-000000000001', expectedRevision: 0, sourceUpdatedAt: '2026-10-23T00:00:00.000Z', sourceFingerprint: 'a'.repeat(64), confirmed: true };
    expect(artifactUnpublishSchema.parse(input)).toEqual(artifactMutation(input, false));
    const publish = { ...input, attachmentId: input.operationId, attachmentHash: 'b'.repeat(64), attachmentSize: 5 };
    expect(artifactPublishSchema.parse(publish)).toEqual(artifactMutation(publish, true));
    for (const value of [{ ...publish, extra: true }, { ...publish, confirmed: false }, { ...publish, attachmentSize: 0 }]) {
      expect(artifactPublishSchema.safeParse(value).success).toBe(false); expect(() => artifactMutation(value, true)).toThrow();
    }
    const doc = new ApiContractController().getOpenApiDocument() as any;
    const base = '/api/v1/documents/artifacts/{kind}/{id}';
    expect(doc.paths[`${base}/confirm`].post.requestBody.content['application/json'].schema.$ref).toContain('DocumentArtifactPublish');
    expect(doc.components.schemas.DocumentArtifactPublish.properties.confirmed.const).toBe(true);
    expect(doc.components.schemas.DocumentArtifactState.additionalProperties).toBe(false);
    expect(doc.components.schemas.DocumentArtifactCandidates.properties.items.items.properties.fileName.type).toBe('string');
    expect(doc.paths[base].get.parameters.some((p: any) => p.name === 'operationId')).toBe(true);
  });
});
