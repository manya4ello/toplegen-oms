import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';

export const outstandingPurchaseStatuses = [
  'sent',
  'supplier_exception',
  'confirmed_by_supplier',
  'partial_ready',
  'in_transit',
  'partially_received',
];

export async function purchaseOwnerWhere(
  db: Pick<Prisma.TransactionClient, 'authUser'>,
  tenantId: string,
  actor: AuthUser,
): Promise<Prisma.ProcPurchaseOrderWhereInput> {
  if (companyVisibilityWhere(actor).managerUserId === undefined) return {};
  // Historical orders identify their owner by display name only.
  const count = await db.authUser.count({
    where: { tenantId, displayName: actor.displayName },
  });
  return count === 1
    ? { responsibleUser: actor.displayName }
    : { id: { in: [] } };
}
