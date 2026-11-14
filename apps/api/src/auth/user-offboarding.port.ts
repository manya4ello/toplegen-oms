import type { Prisma } from '@prisma/client';
import type { AuthUser } from './auth.types';

export const USER_OFFBOARDING_PORT = Symbol('USER_OFFBOARDING_PORT');

export type UserOffboardingMutation = (
  transaction: Prisma.TransactionClient,
) => Promise<void>;

export interface UserOffboardingPort {
  offboardAuthorizedUser(
    actor: AuthUser,
    userId: string,
    mutation?: UserOffboardingMutation,
  ): Promise<{ personalConnectors: number; revokedGrants: number }>;
}
