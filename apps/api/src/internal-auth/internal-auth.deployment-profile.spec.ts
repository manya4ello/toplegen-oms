import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { InternalAuthService } from './internal-auth.service';

describe('InternalAuthService deployment profile', () => {
  it('does not require or seed cross-customer staff in single-company mode', async () => {
    const previousSecret = process.env.INTERNAL_SESSION_SECRET;
    delete process.env.INTERNAL_SESSION_SECRET;
    const prisma = {
      connectIfConfigured: jest.fn(),
      internalStaff: { findUnique: jest.fn(), create: jest.fn() },
    };
    const profile = new DeploymentProfileService({
      NODE_ENV: 'production',
      SINGLE_COMPANY_TENANT_NAME: 'Acme',
      SINGLE_COMPANY_TENANT_SLUG: 'acme-company',
    });
    const service = new InternalAuthService(
      prisma as unknown as PrismaService,
      {} as never,
      profile,
    );

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(prisma.connectIfConfigured).not.toHaveBeenCalled();
    expect(prisma.internalStaff.create).not.toHaveBeenCalled();

    if (previousSecret === undefined) {
      delete process.env.INTERNAL_SESSION_SECRET;
    } else {
      process.env.INTERNAL_SESSION_SECRET = previousSecret;
    }
  });
});
