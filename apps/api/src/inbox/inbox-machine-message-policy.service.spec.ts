import { InboxMachineMessagePolicyService } from './inbox-machine-message-policy.service';

describe('InboxMachineMessagePolicyService', () => {
  const service = new InboxMachineMessagePolicyService();

  it('recognizes a delivery-status notification from bounded transport facts', () => {
    expect(
      service.classify({
        fromEmail: 'mailer-daemon@googlemail.com',
        subject: 'Delivery Status Notification (Failure)',
        bodyText: 'The message could not be delivered.',
        machineFacts: {
          recipients: { to: ['store@example.com'], cc: [] },
          autoSubmitted: 'auto-replied',
          contentType: 'multipart/report; report-type=delivery-status',
          reportType: 'delivery-status',
          inReplyTo: '<outbound@example.com>',
          references: ['<outbound@example.com>'],
        },
      }),
    ).toEqual({
      kind: 'machine_notification',
      reasonCode: 'delivery_status_notification',
      correlationReferences: ['<outbound@example.com>'],
    });
  });

  it('keeps an uncorrelated delivery-status notification non-actionable', () => {
    expect(
      service.classify({
        fromEmail: 'postmaster@example.com',
        subject: 'Undeliverable: quotation',
        bodyText: 'Delivery failed.',
        machineFacts: {
          recipients: { to: [], cc: [] },
          autoSubmitted: null,
          contentType: 'message/delivery-status',
          reportType: 'delivery-status',
          inReplyTo: null,
          references: [],
        },
      }),
    ).toEqual({
      kind: 'machine_notification',
      reasonCode: 'delivery_status_notification',
      correlationReferences: [],
    });
  });

  it('does not classify human prose as a delivery notification', () => {
    expect(
      service.classify({
        fromEmail: 'buyer@example.com',
        subject: 'Question about delivery failure handling',
        bodyText: 'Can you explain what happens after a delivery failure?',
        machineFacts: {
          recipients: { to: ['sales@example.com'], cc: [] },
          autoSubmitted: null,
          contentType: 'text/plain',
          reportType: null,
          inReplyTo: null,
          references: [],
        },
      }),
    ).toEqual({ kind: 'ordinary' });
  });

  it('recognizes an automatic reply only when machine evidence is present', () => {
    expect(
      service.classify({
        fromEmail: 'buyer@example.com',
        subject: 'Automatic reply: vacation',
        bodyText: 'I am away.',
        machineFacts: {
          recipients: { to: ['sales@example.com'], cc: [] },
          autoSubmitted: 'auto-replied',
          contentType: 'text/plain',
          reportType: null,
          inReplyTo: null,
          references: [],
        },
      }),
    ).toEqual({
      kind: 'machine_notification',
      reasonCode: 'automatic_reply',
      correlationReferences: [],
    });
  });
});
