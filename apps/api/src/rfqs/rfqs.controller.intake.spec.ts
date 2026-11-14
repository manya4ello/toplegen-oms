import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { RfqsController } from './rfqs.controller';

describe('RfqsController reviewed intake boundary', () => {
  it('requires company visibility permission for internal and phone intake', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        RfqsController.prototype.createRfq,
      ),
    ).toEqual(['rfq.write', 'companies.read']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        RfqsController.prototype.capturePhoneIntake,
      ),
    ).toEqual(['rfq.write', 'companies.read']);
  });

  it('requires RFQ, company and Inbox permissions for email preview and confirm', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        RfqsController.prototype.previewFromThread,
      ),
    ).toEqual(['rfq.write', 'companies.read', 'inbox.read', 'inbox.write']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        RfqsController.prototype.confirmFromThread,
      ),
    ).toEqual(['rfq.write', 'companies.read', 'inbox.read', 'inbox.write']);
  });

  it('rejects phone and email confirm without Idempotency-Key', async () => {
    const service = {
      capturePhoneIntake: jest.fn(),
      confirmThreadIntake: jest.fn(),
    };
    const idempotency = { run: jest.fn() };
    const controller = new RfqsController(
      service as never,
      idempotency as never,
    );

    await expect(
      controller.capturePhoneIntake({} as never, actor, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.confirmFromThread('thread-1', {} as never, actor, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(idempotency.run).not.toHaveBeenCalled();
  });

  it('routes the compatibility POST through reviewed intake instead of createManual', async () => {
    const reviewed = { rfq: { id: 'rfq-1' } };
    const service = {
      confirmReviewedIntake: jest.fn().mockResolvedValue(reviewed),
      createManual: jest.fn(),
    };
    const idempotency = {
      run: jest.fn(async (_context: unknown, fn: () => unknown) => ({
        response: await fn(),
      })),
    };
    const controller = new RfqsController(
      service as never,
      idempotency as never,
    );
    const body = {
      requesterCompanyId: '20000000-0000-0000-0000-000000000001',
      responsibleUserId: actor.id,
      responsibleRoleCode: 'sales_manager',
      nextAction: 'Review request',
      sourceNotes: 'Compatibility API intake',
      lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
    } as never;

    await expect(controller.createRfq(body, actor, 'compat-1')).resolves.toBe(
      reviewed,
    );
    expect(service.createManual).not.toHaveBeenCalled();
    expect(service.confirmReviewedIntake).toHaveBeenCalledWith(
      body,
      actor,
      'compat-1',
      expect.objectContaining({
        sourceType: 'offline',
        sourceChannel: 'internal-api:rfq',
      }),
    );
  });
});

const actor = {
  id: '10000000-0000-0000-0000-000000000001',
  tenantId: 'tenant-1',
} as never;
