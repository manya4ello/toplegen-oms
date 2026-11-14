import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '../auth/auth.service';
import { TenantContextService } from './tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { DeploymentProfileService } from './deployment-profile.service';

@Injectable()
export class TenantInjectionMiddleware implements NestMiddleware {
  constructor(
    private readonly authService: AuthService,
    private readonly tenantContext: TenantContextService,
    private readonly prismaService: PrismaService,
    private readonly deploymentProfile: DeploymentProfileService,
  ) {}

  async use(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers['authorization'];
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

    if (token) {
      try {
        let tenantId = await this.authService.resolveTenantIdFromBearerToken(token);
        tenantId = tenantId ?? 'default';
        if (
          tenantId === 'default' &&
          this.deploymentProfile.isSingleCompany &&
          this.deploymentProfile.selectedTenantId
        ) {
          tenantId = this.deploymentProfile.selectedTenantId;
        }
        return this.tenantContext.run(tenantId, () => next());
      } catch {
        // fall through to slug-based resolution
      }
    }

    if (this.deploymentProfile.isSingleCompany) {
      const tenantId = this.deploymentProfile.selectedTenantId;
      if (!tenantId) {
        res.status(503).json({
          message: 'Single-company deployment is not initialized',
          code: 'DEPLOYMENT_NOT_READY',
        });
        return;
      }
      return this.tenantContext.run(tenantId, () => next());
    }

    // Fallback: resolve by slug from header (set by Next.js middleware for subdomain routing)
    const slug = req.headers['x-tenant-slug'] as string | undefined;
    if (slug && this.prismaService.connectionEnabled) {
      this.prismaService.tenant
        .findUnique({ where: { slug } })
        .then((tenant) => {
          if (tenant) {
            this.tenantContext.run(tenant.id, () => next());
          } else {
            next();
          }
        })
        .catch(() => next());
      return;
    }

    next();
  }
}
