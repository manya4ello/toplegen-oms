export const participantRoles = ['dealer', 'endCustomer', 'quoteRecipient', 'buyerPayer', 'shipTo', 'pricingParty'] as const;
export type ParticipantRole = typeof participantRoles[number];
export type TransactionScheme = 'dealer_sale' | 'direct_customer' | 'customer_quote_dealer_order';
export type TransactionParticipants = { schemaVersion: 1; scheme: TransactionScheme } & Record<ParticipantRole, { companyId: string; name: string }>;
export interface RevisionProof { revisionId: string; revisionNo: number; revisionSnapshotHash: string }
export interface ConversionPreview extends RevisionProof { participants: TransactionParticipants | null; totalAmount: string; currencyCode: string; validUntil: string }
