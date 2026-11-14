export type TriggerCategory =
  | 'rfq_no_response'
  | 'low_margin'
  | 'overdue_payment_in'
  | 'overdue_payment_out'
  | 'new_payable'
  | 'shipment_delay'
  | 'trial_overdue'
  | 'incomplete_shipment_docs'
  | 'service_token_expiry_30'
  | 'service_token_expiry_7'
  | 'integration_sync'
  | 'claim_overdue';

export type Channel = 'in_app' | 'email' | 'telegram';
export type RecipientType = 'responsible_user' | 'role' | 'specific_user';

export interface NotificationRuleRecord {
  id: string;
  name: string;
  triggerCategory: TriggerCategory;
  delayMinutes: number;
  recipientType: RecipientType;
  recipientValue: string | null;
  channels: Channel[];
  senderIdentityId: string | null;
  senderActorUserId: string | null;
  isActive: boolean;
}

export interface CreateRuleInput {
  name: string;
  triggerCategory: TriggerCategory;
  delayMinutes?: number;
  recipientType: RecipientType;
  recipientValue?: string | null;
  channels: Channel[];
  senderIdentityId?: string | null;
}
