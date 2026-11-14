import { buildComposeEmailPayload } from './compose-email-model';

describe('buildComposeEmailPayload', () => {
  it('builds a standalone email without a fake operational entity', () => {
    expect(
      buildComposeEmailPayload({
        recipient: ' customer@example.test ',
        subject: ' Status update ',
        text: ' Hello ',
        senderIdentityId: 'email:identity:v1',
      }),
    ).toEqual({
      recipient: 'customer@example.test',
      subject: 'Status update',
      text: 'Hello',
      senderIdentityId: 'email:identity:v1',
    });
  });

  it('keeps the complete operational entity context when it is supplied', () => {
    expect(
      buildComposeEmailPayload({
        recipient: 'buyer@example.test',
        subject: 'RFQ update',
        text: 'Prepared reply',
        senderIdentityId: 'email:identity:v1',
        entityType: 'rfq',
        entityId: 'rfq-1',
        entityRef: 'RFQ-001',
      }),
    ).toEqual({
      recipient: 'buyer@example.test',
      subject: 'RFQ update',
      text: 'Prepared reply',
      senderIdentityId: 'email:identity:v1',
      entityType: 'rfq',
      entityId: 'rfq-1',
      entityRef: 'RFQ-001',
    });
  });

  it('rejects a partial operational entity context', () => {
    expect(() =>
      buildComposeEmailPayload({
        recipient: 'buyer@example.test',
        subject: 'RFQ update',
        text: 'Prepared reply',
        senderIdentityId: 'email:identity:v1',
        entityType: 'rfq',
      }),
    ).toThrow('entityType and entityId must be supplied together');
  });
});
