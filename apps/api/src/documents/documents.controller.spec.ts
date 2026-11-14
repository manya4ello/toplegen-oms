import { ForbiddenException } from '@nestjs/common';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

function actor(permissions: PermissionCode[]): AuthUser {
  return {
    id: 'user-1',
    tenantId: 'tenant-1',
    login: 'user@example.test',
    displayName: 'User',
    roles: ['custom'],
    permissions,
  };
}

function setup() {
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const prisma = {
    connectionEnabled: true,
    docLinkedDocument: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'document-1',
          entityType: 'quotation',
          entityId: 'quotation-1',
          documentType: 'quotation',
          documentNo: 'DOC-0001',
          title: 'Quotation document',
          status: 'draft',
          fileCount: 1,
          updatedAtText: '2026-07-14T08:00:00.000Z',
        },
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const service = new DocumentsService(
    prisma as never,
    audit as never,
    { getTenantId: () => 'tenant-1' } as never,
  );
  return {
    audit,
    controller: new DocumentsController(service),
    prisma,
  };
}

describe('DocumentsController status mutation permissions', () => {
  it('allows a quotation manager', async () => {
    const { controller } = setup();
    await expect(
      controller.updateDocumentStatus(
        'document-1',
        { status: 'issued' },
        actor(['dashboard.read', 'quotation.manage']),
      ),
    ).resolves.toMatchObject({ document: { status: 'issued' } });
  });

  it.each([
    ['viewer', ['dashboard.read', 'quotation.read']],
    ['approver', ['dashboard.read', 'quotation.read', 'quotation.approve']],
  ] as const)(
    'denies a quotation %s before write or audit',
    async (_role, permissions) => {
      const { audit, controller, prisma } = setup();

      await expect(
        controller.updateDocumentStatus(
          'document-1',
          { status: 'issued' },
          actor([...permissions]),
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.docLinkedDocument.updateMany).not.toHaveBeenCalled();
      expect(audit.recordEvent).not.toHaveBeenCalled();
    },
  );
});
