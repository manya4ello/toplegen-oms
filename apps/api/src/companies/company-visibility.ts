import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';

const RESTRICTED_ROLES = new Set(['sales_manager', 'technologist']);
const FULL_ACCESS_ROLES = new Set([
  'system_admin',
  'director',
  'commercial_director',
]);

/** The canonical policy shared by cache reads and DB predicates before LIMIT. */
export function companyVisibilityWhere(
  actor?: AuthUser,
): Prisma.CrmCompanyWhereInput {
  const restricted =
    actor?.roles?.some((role) => RESTRICTED_ROLES.has(role)) &&
    !actor.roles.some((role) => FULL_ACCESS_ROLES.has(role));
  return restricted && actor ? { managerUserId: actor.id } : {};
}

export function isCompanyVisibleTo(
  company: { managerUserId: string | null },
  actor?: AuthUser,
): boolean {
  const where = companyVisibilityWhere(actor);
  return (
    where.managerUserId === undefined ||
    company.managerUserId === where.managerUserId
  );
}
