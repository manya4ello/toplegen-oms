import { BadRequestException, GoneException } from '@nestjs/common';
import { DEFAULT_ROLE_CATALOG } from '../auth/auth.seed';
import type { AuthUser } from '../auth/auth.types';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { VatController } from '../vat/vat.controller';
import { QuotationsController } from './quotations.controller';

describe('QuotationsController layout rows contract', () => {
  function harness() {
    const service = {
      updateRevisionRows: jest.fn().mockResolvedValue({
        currentRevision: {
          layoutRows: [{ id: 'server-section-id', type: 'section', text: 'Equipment' }],
        },
      }),
    };
    const idempotency = {
      run: jest.fn(async (_context: unknown, fn: () => Promise<unknown>) => ({
        response: await fn(),
        replayed: false,
      })),
    };
    const controller = new (QuotationsController as unknown as new (
      quotationsService: unknown,
      idempotencyService: unknown,
      deliveryService: unknown,
    ) => QuotationsController)(service, idempotency, {});
    const actor = {
      id: 'user-1',
      tenantId: 'tenant-1',
      login: 'sales@example.test',
      displayName: 'Sales',
      roles: ['sales_manager'],
      permissions: ['quotation.manage'],
    } as AuthUser;
    return { service, idempotency, controller, actor };
  }

  it('routes the strict ordered rows command through shared idempotency', async () => {
    const { service, idempotency, controller, actor } = harness();
    const body = {
      revisionId: 'quotation-1-r1',
      revisionNo: 1,
      baseSnapshotHash: 'a'.repeat(64),
      rows: [
        { type: 'section' as const, text: 'Equipment' },
        {
          type: 'product' as const,
          lineId: 'line-1',
          requestedText: 'Machine',
          quantity: 1,
        },
      ],
    };

    const response = await controller.updateRevisionRows(
      'quotation-1',
      body,
      actor,
      'rows-save-1',
    );

    expect(idempotency.run).toHaveBeenCalledWith(
      {
        tenantId: 'tenant-1',
        userId: 'user-1',
        key: 'rows-save-1',
        method: 'PATCH',
        path: '/quotations/quotation-1/rows',
        requestBody: body,
      },
      expect.any(Function),
    );
    expect(service.updateRevisionRows).toHaveBeenCalledWith(
      'quotation-1',
      body,
      actor,
    );
    expect(response.currentRevision.layoutRows[0].id).toBe('server-section-id');
  });

  it('requires Idempotency-Key for the strict rows endpoint', async () => {
    const { service, idempotency, controller, actor } = harness();

    await expect(
      controller.updateRevisionRows(
        'quotation-1',
        {
          revisionId: 'quotation-1-r1',
          revisionNo: 1,
          baseSnapshotHash: 'a'.repeat(64),
          rows: [],
        },
        actor,
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.updateRevisionRows).not.toHaveBeenCalled();
    expect(idempotency.run).not.toHaveBeenCalled();
  });

  it.each([
    [
      'product-only legacy body',
      {
        lines: [
          { id: 'line-1', requestedText: 'Machine', quantity: 1 },
        ],
      },
    ],
    [
      'structural legacy body',
      {
        lines: [
          { type: 'section', text: 'Equipment' },
          { id: 'line-1', requestedText: 'Machine', quantity: 1 },
        ],
      },
    ],
    [
      'rows command sent to the legacy URL',
      {
        revisionId: 'quotation-1-r1',
        revisionNo: 1,
        baseSnapshotHash: 'a'.repeat(64),
        rows: [
          {
            type: 'product',
            lineId: 'line-1',
            requestedText: 'Machine',
            quantity: 1,
          },
        ],
      },
    ],
  ])(
    'retires %s without invoking any mutation service',
    (_label, body) => {
      const { service, controller, actor } = harness();
      let caught: unknown;
      try {
        controller.updateRevisionLines('quotation-1', body, actor);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(GoneException);
      const gone = caught as GoneException;
      expect(gone.getStatus()).toBe(410);
      expect(gone.getResponse()).toMatchObject({
        code: 'QUOTATION_ROWS_ENDPOINT_REQUIRED',
        quotationId: 'quotation-1',
        suggestedActions: [
          'reload_quotation_workspace',
          'save_via_rows_endpoint',
        ],
      });
      expect(service.updateRevisionRows).not.toHaveBeenCalled();
    },
  );
});

describe('quotation VAT override and row-edit rights', () => {
  const required = (handler: object) =>
    Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler) as string[];

  it('lets a quotation reader see selectable VAT rules but only a quotation manager pin one', () => {
    expect(required(QuotationsController.prototype.listQuotationVatRules)).toEqual(['quotation.read']);
    expect(required(QuotationsController.prototype.updateQuotationVatRule)).toEqual(['quotation.manage']);
  });

  it('refuses row edits to an approver who holds only quotation.approve', () => {
    expect(required(QuotationsController.prototype.updateRevisionRows)).toEqual(['quotation.manage']);
  });

  it('keeps the tenant VAT rule catalog away from a sales manager', () => {
    expect(required(VatController.prototype.list)).toEqual(['settings.read']);
    const salesManager = DEFAULT_ROLE_CATALOG.find((role) => role.code === 'sales_manager');
    expect(salesManager?.permissions).not.toContain('settings.read');
  });
});
