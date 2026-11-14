import { BadRequestException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { QuotationsController } from './quotations.controller';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-a',
  login: 'sales@example.com',
  displayName: 'Sales Sender',
  roles: ['sales_manager'],
  permissions: ['quotation.manage', 'email.send'],
};

const request = {
  revisionId: 'revision-1',
  revisionNo: 1,
  generatedDocumentId: '22222222-2222-4222-8222-222222222222',
  recipientCandidateId: 'contact:33333333-3333-4333-8333-333333333333',
  senderIdentityId: 'gmail:44444444-4444-4444-8444-444444444444',
  language: 'en',
  subject: 'Quotation QT-1',
  bodyText: 'Please find the approved quotation attached.',
};

describe('QuotationsController durable delivery contract', () => {
  function harness() {
    const quotations = {
    };
    const idempotency = {};
    const delivery = {
      createDelivery: jest.fn().mockResolvedValue({
        deliveryId: '55555555-5555-4555-8555-555555555555',
        status: 'sent',
      }),
    };
    const controller = new (QuotationsController as unknown as new (
      quotationsService: unknown,
      idempotencyService: unknown,
      deliveryService: unknown,
    ) => QuotationsController)(quotations, idempotency, delivery);
    return { controller, quotations, delivery };
  }

  it('requires Idempotency-Key and never falls through to the legacy false-success mutation', async () => {
    const { controller, quotations, delivery } = harness();

    expect(() =>
      (controller.sendQuotation as unknown as Function)(
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        request,
        actor,
        undefined,
      ),
    ).toThrow(BadRequestException);

    expect(delivery.createDelivery).not.toHaveBeenCalled();
  });

  it('delegates the exact revision, generated artifact, recipient, and sender to durable delivery', async () => {
    const { controller, quotations, delivery } = harness();

    await (controller.sendQuotation as unknown as Function)(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      request,
      actor,
      'send-key-1',
    );

    expect(delivery.createDelivery).toHaveBeenCalledWith(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      request,
      actor,
      'send-key-1',
    );
  });
});
