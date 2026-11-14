import { PrismaService } from './database/prisma.service';
import { SingleCompanyBootstrapService } from './tenants/single-company-bootstrap.service';

type StartupApplication = {
  listen(port: string | number): Promise<unknown>;
};

type StartupPrisma = Pick<PrismaService, 'connectIfConfigured'>;
type StartupTenantBootstrap = Pick<
  SingleCompanyBootstrapService,
  'initializeTenant'
>;

export async function initializeBeforeApplicationListen(
  prisma: StartupPrisma,
  singleCompanyBootstrap: StartupTenantBootstrap,
): Promise<void> {
  await prisma.connectIfConfigured();
  await singleCompanyBootstrap.initializeTenant();
}

export async function listenAfterStartupInitialization(
  app: StartupApplication,
  prisma: StartupPrisma,
  singleCompanyBootstrap: StartupTenantBootstrap,
  port: string | number,
): Promise<void> {
  await initializeBeforeApplicationListen(prisma, singleCompanyBootstrap);
  await app.listen(port);
}
