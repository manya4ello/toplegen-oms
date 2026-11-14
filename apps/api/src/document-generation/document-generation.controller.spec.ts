import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { DocumentGenerationController } from './document-generation.controller';
import type { DocumentGenerationService } from './document-generation.service';
import type { GeneratedDocument } from './document-generation.types';

function actor(permissions: PermissionCode[]): AuthUser {
  return {
    id: 'user-1',
    tenantId: 'tenant-1',
    login: 'user@example.test',
    displayName: 'User',
    roles: ['sales_manager'],
    permissions,
  };
}

function document(
  entityType: 'quotation' | 'shipment' = 'quotation',
): GeneratedDocument {
  const isShipment = entityType === 'shipment';
  return {
    id: isShipment
      ? 'f377b06c-bd63-4cb6-9f39-9f59d8821956'
      : '5f1da04f-8e8b-4f4f-b0a9-8159293a3e31',
    entityType,
    entityId: isShipment ? 'shipment-1' : 'quotation-1',
    documentType: isShipment ? 'shipment' : 'quotation',
    language: 'en',
    version: 1,
    title: isShipment ? 'Shipment' : 'Quotation',
    htmlContent: isShipment ? '<p>Shipment</p>' : '<p>Quotation</p>',
    sendStatus: 'created',
    sentAt: null,
    createdByLogin: 'sales@example.test',
    documentLanguageSource: 'user_selected',
    createdAt: '2026-07-14T00:00:00.000Z',
    sourceRevisionId: isShipment ? null : 'revision-1',
    sourceRevisionNo: isShipment ? null : 1,
    artifactSha256: 'a'.repeat(64),
    artifactSize: 1024,
  };
}

describe('DocumentGenerationController entity permissions', () => {
  const generated = document();
  const service = {
    generateDocument: jest.fn().mockResolvedValue(generated),
    listGeneratedDocuments: jest.fn().mockResolvedValue([]),
    getGeneratedDocument: jest.fn().mockResolvedValue(generated),
    getGeneratedPdf: jest.fn(),
    markAsSent: jest
      .fn()
      .mockRejectedValue(
        new ConflictException({ code: 'QUOTATION_DELIVERY_REQUIRED' }),
      ),
  };
  const controller = new DocumentGenerationController(
    service as unknown as DocumentGenerationService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('requires entity write permission to generate a quotation document', async () => {
    expect(() =>
      controller.generateDocument(
        'quotation',
        'quotation-1',
        { documentType: 'quotation' },
        actor(['dashboard.read', 'quotation.read']),
      ),
    ).toThrow(ForbiddenException);

    await expect(
      controller.generateDocument(
        'quotation',
        'quotation-1',
        { documentType: 'quotation' },
        actor(['dashboard.read', 'quotation.read', 'quotation.manage']),
      ),
    ).resolves.toMatchObject({ document: { id: generated.id } });
  });

  it('requires entity read permission to list or download quotation documents', async () => {
    await expect(
      controller.listGeneratedDocuments(
        'quotation',
        'quotation-1',
        actor(['dashboard.read']),
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.downloadDocument(generated.id, actor(['dashboard.read'])),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.downloadDocument(
        generated.id,
        actor(['dashboard.read', 'quotation.read']),
      ),
    ).resolves.toBe(generated.htmlContent);
  });

  it('requires both entity write and email permissions before marking a shipment sent', async () => {
    await expect(
      controller.markAsSent(
        generated.id,
        actor(['dashboard.read', 'quotation.manage']),
      ),
    ).rejects.toThrow(ForbiddenException);

    const shipmentDocument = document('shipment');
    service.getGeneratedDocument.mockResolvedValueOnce(shipmentDocument);
    service.markAsSent.mockResolvedValueOnce(shipmentDocument);

    await expect(
      controller.markAsSent(
        shipmentDocument.id,
        actor(['dashboard.read', 'shipment.write', 'email.send']),
      ),
    ).resolves.toEqual({ document: shipmentDocument });
  });

  it('propagates the quotation delivery conflict instead of claiming mark-sent success', async () => {
    await expect(
      controller.markAsSent(
        generated.id,
        actor(['dashboard.read', 'quotation.manage', 'email.send']),
      ),
    ).rejects.toMatchObject({
      response: { code: 'QUOTATION_DELIVERY_REQUIRED' },
    });
  });
});
