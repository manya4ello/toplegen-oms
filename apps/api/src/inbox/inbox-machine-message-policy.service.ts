import { Injectable } from '@nestjs/common';
import type { IncomingEmailMachineFacts } from '../email/email.types';

export type InboxMachineMessageReasonCode =
  | 'delivery_status_notification'
  | 'automatic_reply';

export type InboxMachineMessageDecision =
  | { readonly kind: 'ordinary' }
  | {
      readonly kind: 'machine_notification';
      readonly reasonCode: InboxMachineMessageReasonCode;
      readonly correlationReferences: readonly string[];
    };

@Injectable()
export class InboxMachineMessagePolicyService {
  classify(input: {
    readonly fromEmail: string;
    readonly subject: string;
    readonly bodyText: string;
    readonly machineFacts?: IncomingEmailMachineFacts;
  }): InboxMachineMessageDecision {
    const facts = input.machineFacts;
    if (!facts) return { kind: 'ordinary' };

    const sender = input.fromEmail.trim().toLowerCase();
    const subject = input.subject.trim().toLowerCase();
    const contentType = facts.contentType?.toLowerCase() ?? '';
    const reportType = facts.reportType?.toLowerCase() ?? '';
    const isDeliveryReport =
      reportType === 'delivery-status' ||
      contentType.startsWith('message/delivery-status') ||
      (contentType.includes('multipart/report') &&
        contentType.includes('report-type=delivery-status'));
    const isMailerDaemon =
      sender.startsWith('mailer-daemon@') || sender.startsWith('postmaster@');
    const deliverySubject =
      subject.includes('delivery status notification') ||
      subject.startsWith('undeliverable:') ||
      subject.startsWith('delivery failure') ||
      subject.startsWith('mail delivery failed');

    if (isDeliveryReport || (isMailerDaemon && deliverySubject)) {
      return {
        kind: 'machine_notification',
        reasonCode: 'delivery_status_notification',
        correlationReferences: uniqueReferences(facts),
      };
    }

    const autoSubmitted = facts.autoSubmitted?.trim().toLowerCase();
    if (autoSubmitted && autoSubmitted !== 'no') {
      return {
        kind: 'machine_notification',
        reasonCode: 'automatic_reply',
        correlationReferences: uniqueReferences(facts),
      };
    }

    return { kind: 'ordinary' };
  }
}

function uniqueReferences(facts: IncomingEmailMachineFacts): string[] {
  return Array.from(
    new Set(
      [facts.inReplyTo, ...facts.references].filter(
        (value): value is string => Boolean(value),
      ),
    ),
  );
}
