import { Prisma } from '@prisma/client';

/** Staff corrections of a requester never transfer the previous portal grant. */
export function livePortalRfqWhere(tenantId: string, companyId: string): Prisma.SalesRfqWhereInput {
  return { tenantId, requesterCompanyId: companyId, portalRequesterBindingJson: { equals: Prisma.DbNull } };
}
