import { BadRequestException } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { QuotationsController } from './quotations.controller';

describe('QuotationsController approval contract', () => {
  it('uses quotation.approve for approve and reject while request remains quotation.manage', () => {
    const requestPermissions = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      QuotationsController.prototype.requestApproval,
    );
    const approvePermissions = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      QuotationsController.prototype.approveQuotation,
    );
    const rejectPermissions = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      (QuotationsController.prototype as never as Record<string, unknown>)[
        'rejectQuotationApproval'
      ],
    );

    expect(requestPermissions).toEqual(['quotation.manage']);
    expect(approvePermissions).toEqual(['quotation.approve']);
    expect(rejectPermissions).toEqual(['quotation.approve']);
  });

  it('requires Idempotency-Key before dispatching an approval request', async () => {
    const quotations = { requestApproval: jest.fn() };
    const idempotency = { run: jest.fn() };
    const controller = new (QuotationsController as never as {
      new (...args: unknown[]): QuotationsController;
    })(quotations, idempotency);

    await expect(
      (controller.requestApproval as never as (...args: unknown[]) => unknown)(
        'quotation-id',
        { revisionId: 'revision-1', revisionNo: 1 },
        {
          id: 'actor-id',
          tenantId: 'tenant-id',
          login: 'sales',
          displayName: 'Sales',
          roles: ['sales_manager'],
          permissions: ['quotation.manage'],
        },
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(idempotency.run).not.toHaveBeenCalled();
    expect(quotations.requestApproval).not.toHaveBeenCalled();
  });

  it.each([
    ['approveQuotation', 'approveQuotation'],
    ['rejectQuotationApproval', 'rejectQuotationApproval'],
  ] as const)(
    'requires Idempotency-Key before dispatching %s',
    async (controllerMethod, serviceMethod) => {
      const quotations = { [serviceMethod]: jest.fn() };
      const idempotency = { run: jest.fn() };
      const controller = new (QuotationsController as never as {
        new (...args: unknown[]): QuotationsController;
      })(quotations, idempotency);

      await expect(
        (controller[controllerMethod] as never as (
          ...args: unknown[]
        ) => Promise<unknown>)(
          'quotation-id',
          { revisionId: 'revision-1', revisionNo: 1 },
          {
            id: 'director-id',
            tenantId: 'tenant-id',
            login: 'director',
            displayName: 'Director',
            roles: ['director'],
            permissions: ['quotation.approve'],
          },
          undefined,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(idempotency.run).not.toHaveBeenCalled();
      expect(quotations[serviceMethod]).not.toHaveBeenCalled();
    },
  );

  it('routes an approval request through the shared idempotency service', async () => {
    const actor = {
      id: 'actor-id',
      tenantId: 'tenant-id',
      login: 'sales',
      displayName: 'Sales',
      roles: ['sales_manager'],
      permissions: ['quotation.manage'],
    };
    const body = {
      revisionId: 'revision-1',
      revisionNo: 1,
      revisionSnapshotHash: 'a'.repeat(64),
    };
    const response = { quotation: { id: 'quotation-id' } };
    const quotations = {
      requestApproval: jest.fn().mockResolvedValue(response),
    };
    const idempotency = {
      run: jest.fn(async (_context: unknown, operation: () => Promise<unknown>) => ({
        response: await operation(),
        replayed: false,
      })),
    };
    const controller = new (QuotationsController as never as {
      new (...args: unknown[]): QuotationsController;
    })(quotations, idempotency);

    await expect(
      controller.requestApproval(
        'quotation-id',
        body,
        actor as never,
        ' approval-key ',
      ),
    ).resolves.toBe(response);
    expect(idempotency.run).toHaveBeenCalledWith(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: 'approval-key',
        method: 'POST',
        path: '/quotations/quotation-id/request-approval',
        requestBody: body,
      },
      expect.any(Function),
    );
    expect(quotations.requestApproval).toHaveBeenCalledWith(
      'quotation-id',
      body,
      actor,
      'approval-key',
    );
  });

  it.each([
    [
      'approveQuotation',
      'approveQuotation',
      '/quotations/quotation-id/approve',
    ],
    [
      'rejectQuotationApproval',
      'rejectQuotationApproval',
      '/quotations/quotation-id/reject-approval',
    ],
  ] as const)(
    'routes %s through shared idempotency with the exact endpoint path',
    async (controllerMethod, serviceMethod, path) => {
      const actor = {
        id: 'director-id',
        tenantId: 'tenant-id',
        login: 'director',
        displayName: 'Director',
        roles: ['director'],
        permissions: ['quotation.approve'],
      };
      const body = { revisionId: 'revision-1', revisionNo: 1 };
      const response = { quotation: { id: 'quotation-id' } };
      const quotations = {
        [serviceMethod]: jest.fn().mockResolvedValue(response),
      };
      const idempotency = {
        run: jest.fn(
          async (_context: unknown, operation: () => Promise<unknown>) => ({
            response: await operation(),
            replayed: false,
          }),
        ),
      };
      const controller = new (QuotationsController as never as {
        new (...args: unknown[]): QuotationsController;
      })(quotations, idempotency);

      await expect(
        controller[controllerMethod](
          'quotation-id',
          body,
          actor as never,
          'decision-key',
        ),
      ).resolves.toBe(response);
      expect(idempotency.run).toHaveBeenCalledWith(
        expect.objectContaining({
          key: 'decision-key',
          method: 'POST',
          path,
          requestBody: body,
        }),
        expect.any(Function),
      );
      expect(quotations[serviceMethod]).toHaveBeenCalledWith(
        'quotation-id',
        body,
        actor,
        'decision-key',
      );
    },
  );
});
