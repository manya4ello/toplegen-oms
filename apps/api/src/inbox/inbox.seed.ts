import type { InboxThreadWorkspace } from './inbox.types';

export interface InboxThreadRecord extends InboxThreadWorkspace {
  piiRevision?: number;
  requesterCompanyId: string | null;
  requesterContactId: string | null;
  ownerUserId?: string | null;
}

export const DEFAULT_THREADS: InboxThreadRecord[] = [
  {
    thread: {
      id: 'dd000001-0000-0000-0000-000000000001',
      sourceType: 'email',
      subject: 'Need cordless drill offer for Haifa site',
      senderText: 'irina@atlas.example',
      status: 'new',
      assignedUser: null,
      companyName: 'Atlas Industrial',
      contactName: 'Irina Volkova',
      receivedAt: '2026-03-31T08:15:00Z',
      latestMessagePreview:
        'Need price and lead time for 12 units of DHP486 or equivalent.',
      externalThreadRef: 'email-atlas-001',
      riskLevel: 'urgent',
      suggestedCompanyName: 'Atlas Industrial',
      intakeType: 'rfq',
      linkedEntityType: null,
      linkedEntityId: null,
      linkedEntityRef: null,
    },
    requesterCompanyId: 'aa000001-0000-0000-0000-000000000001',
    requesterContactId: 'cc000001-0000-0000-0000-000000000001',
    linkedRfqId: null,
    messages: [
      {
        id: 'ee000001-0000-0000-0000-000000000001',
        direction: 'incoming',
        senderText: 'Irina Volkova <irina@atlas.example>',
        bodyText:
          'Need price and lead time for 12 units of DHP486 or equivalent. Please also quote spare batteries.',
        receivedAt: '2026-03-31T08:15:00Z',
      },
    ],
    availableCompanies: [],
  },
  {
    thread: {
      id: 'dd000002-0000-0000-0000-000000000001',
      sourceType: 'whatsapp',
      subject: 'Request for consumable discs',
      senderText: '+972-54-100-3000',
      status: 'assigned',
      assignedUser: 'Purchaser',
      companyName: 'Harbor Contracting',
      contactName: 'Nina Azarov',
      receivedAt: '2026-03-31T10:05:00Z',
      latestMessagePreview:
        'Please send quote for 800 cut discs 125mm under our private label pack.',
      externalThreadRef: 'wa-harbor-002',
      riskLevel: 'attention',
      suggestedCompanyName: 'Harbor Contracting',
      intakeType: 'question',
      linkedEntityType: 'rfq',
      linkedEntityId: 'ff100002-0000-0000-0000-000000000001',
      linkedEntityRef: 'RFQ-2026-0002',
    },
    requesterCompanyId: 'aa000003-0000-0000-0000-000000000001',
    requesterContactId: 'cc000004-0000-0000-0000-000000000001',
    linkedRfqId: 'ff100002-0000-0000-0000-000000000001',
    messages: [
      {
        id: 'ee000002-0000-0000-0000-000000000001',
        direction: 'incoming',
        senderText: 'Nina Azarov',
        bodyText:
          'Please send quote for 800 cut discs 125mm under our private label pack.',
        receivedAt: '2026-03-31T10:05:00Z',
      },
      {
        id: 'ee000003-0000-0000-0000-000000000001',
        direction: 'outgoing',
        senderText: 'Toplegen Sales',
        bodyText:
          'Received. We are mapping it to the current RFQ and will update lead time shortly.',
        receivedAt: '2026-03-31T10:22:00Z',
      },
    ],
    availableCompanies: [],
  },
  {
    thread: {
      id: 'dd000003-0000-0000-0000-000000000001',
      sourceType: 'email',
      subject: 'Supplier answer on GWS180-LI',
      senderText: 'sales@rhine.example',
      status: 'linked',
      assignedUser: 'Purchaser',
      companyName: 'Rhine Tools',
      contactName: 'Laura Weiss',
      receivedAt: '2026-03-31T11:40:00Z',
      latestMessagePreview: 'Lead time 10 days, MOQ 3, price unchanged.',
      externalThreadRef: 'email-rhine-003',
      riskLevel: 'normal',
      suggestedCompanyName: 'Rhine Tools',
      intakeType: 'rfq',
      linkedEntityType: null,
      linkedEntityId: null,
      linkedEntityRef: null,
    },
    requesterCompanyId: 'aa000002-0000-0000-0000-000000000001',
    requesterContactId: 'cc000003-0000-0000-0000-000000000001',
    linkedRfqId: null,
    messages: [
      {
        id: 'ee000004-0000-0000-0000-000000000001',
        direction: 'incoming',
        senderText: 'Laura Weiss <sales@rhine.example>',
        bodyText: 'Lead time 10 days, MOQ 3, price unchanged for GWS180-LI.',
        receivedAt: '2026-03-31T11:40:00Z',
      },
    ],
    availableCompanies: [],
  },
];

export function cloneDefaultThreads(): InboxThreadRecord[] {
  return structuredClone(DEFAULT_THREADS);
}
