import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export const PARTICIPANT_ROLES = ['dealer', 'endCustomer', 'quoteRecipient', 'buyerPayer', 'shipTo', 'pricingParty'] as const;
export type ParticipantRole = typeof PARTICIPANT_ROLES[number];
export type TransactionScheme = 'dealer_sale' | 'direct_customer' | 'customer_quote_dealer_order';
export type TransactionParticipants = { schemaVersion: 1; scheme: TransactionScheme } & Record<ParticipantRole, { companyId: string; name: string }>;
export type ParticipantsInput = { scheme: TransactionScheme } & Record<ParticipantRole, string>;

export function parseParticipantsInput(input: unknown): ParticipantsInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Participants are required');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).length !== 7 || !['dealer_sale', 'direct_customer', 'customer_quote_dealer_order'].includes(String(value.scheme)) ||
    PARTICIPANT_ROLES.some(role => typeof value[role] !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value[role] as string))) {
    throw new BadRequestException('Specify a supported scheme and exactly six company UUIDs');
  }
  const result = value as ParticipantsInput;
  const recipient = result.scheme === 'dealer_sale' ? result.dealer : result.endCustomer;
  const buyer = result.scheme === 'direct_customer' ? result.endCustomer : result.dealer;
  if (result.quoteRecipient !== recipient || result.buyerPayer !== buyer) throw new BadRequestException('Participants do not match the selected scheme');
  return result;
}

export async function resolveParticipants(tx: Prisma.TransactionClient, tenantId: string, input: unknown): Promise<TransactionParticipants> {
  const selected = parseParticipantsInput(input);
  const companies = await tx.crmCompany.findMany({ where: { tenantId, isActive: true, id: { in: PARTICIPANT_ROLES.map(role => selected[role]) } }, select: { id: true, displayName: true } });
  const roles = {} as Record<ParticipantRole, { companyId: string; name: string }>;
  for (const role of PARTICIPANT_ROLES) {
    const company = companies.find(item => item.id === selected[role]);
    if (!company) throw new BadRequestException('Selected company is not available in this organization');
    roles[role] = { companyId: company.id, name: company.displayName };
  }
  return { schemaVersion: 1, scheme: selected.scheme, ...roles };
}
