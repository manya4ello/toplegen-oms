import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard } from './auth.guard';
import { DEFAULT_ROLE_CATALOG, SERVICE_AGENT_ROLE } from './auth.seed';
import { isHumanPrincipal, normalizePrincipalType } from './auth.types';
import { ServiceAccountsController } from './service-accounts.controller';
import { AllowServicePrincipal } from './service-principal.decorator';

const service = {
  id: 'service-1',
  tenantId: 'tenant-1',
  login: 'agent',
  displayName: 'Agent',
  roles: [SERVICE_AGENT_ROLE],
  permissions: [],
  principalType: 'service' as const,
};

class Routes {
  marked() {}
  unmarked() {}
}
AllowServicePrincipal()(Routes.prototype, 'marked', {
  value: Routes.prototype.marked,
});

function guardFor(user: typeof service | (Omit<typeof service, 'principalType'> & { principalType: 'human' })) {
  return new AuthGuard(
    {
      authenticateBearerToken: jest.fn().mockResolvedValue({
        user,
        auth: { source: 'api_token' },
      }),
    } as never,
    { setAuth: jest.fn() } as never,
  );
}

function context(method: string, handler: () => void): ExecutionContext {
  const request = { method, headers: { authorization: 'Bearer tpl_pat_x' } };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
  } as unknown as ExecutionContext;
}

describe('service principal boundary', () => {
  it('fails closed: only a stored human counts as a person', () => {
    expect(isHumanPrincipal('human')).toBe(true);
    expect(isHumanPrincipal(undefined)).toBe(true);
    expect(isHumanPrincipal('ai')).toBe(false);
    expect(isHumanPrincipal('service')).toBe(false);
    expect(normalizePrincipalType('service')).toBe('service');
    expect(normalizePrincipalType('ai')).toBe('ai');
  });

  it('lets a service account reach only marked routes, for reads and writes alike', async () => {
    const guard = guardFor(service);
    for (const method of ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE']) {
      await expect(
        guard.canActivate(context(method, Routes.prototype.marked)),
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(context(method, Routes.prototype.unmarked)),
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it('changes nothing for a person', async () => {
    const guard = guardFor({ ...service, principalType: 'human' });
    for (const method of ['GET', 'POST']) {
      await expect(
        guard.canActivate(context(method, Routes.prototype.unmarked)),
      ).resolves.toBe(true);
    }
  });

  it('keeps the role to reading, tasks and drafts', () => {
    const role = DEFAULT_ROLE_CATALOG.find((r) => r.code === SERVICE_AGENT_ROLE);
    expect(role?.isSystem).toBe(true);
    // The exact list: a deny-list missed every permission nobody thought to name (companies.write,
    // tasks.oversee, rfq.approve...). Widening this role must change this test on purpose.
    expect([...(role?.permissions ?? [])].sort()).toEqual([
      'companies.read',
      'products.read',
      'purchase_order.read',
      'quotation.manage',
      'quotation.read',
      'rfq.read',
      'rfq.write',
      'sales_order.read',
      'shipment.read',
      'tasks.read',
      'tasks.write',
    ]);
  });

  it('opens exactly these routes: every addition is a decision about its response', () => {
    const marked = sourceFiles(join(__dirname, '..'))
      .flatMap((file) => markedRoutes(file))
      .sort();
    expect(marked).toEqual(
      [
        'ai/api-entity-resolver.controller.ts resolveCompany',
        'ai/api-entity-resolver.controller.ts resolveContact',
        'ai/api-entity-resolver.controller.ts resolvePhone',
        'ai/api-entity-resolver.controller.ts resolveProduct',
        'auth/api-tokens.controller.ts list',
        'public-api/operational-api.controller.ts createQuotation',
        'public-api/operational-api.controller.ts createTask',
        'public-api/operational-api.controller.ts listTaskAssignees',
        'public-api/operational-api.controller.ts listDirectTradeRecords',
        'public-api/operational-api.controller.ts getDirectTradeRecord',
        'public-api/operational-api.controller.ts getPurchaseOrder',
        'public-api/operational-api.controller.ts getQuotation',
        'public-api/operational-api.controller.ts getSalesOrder',
        'public-api/operational-api.controller.ts getSalesOrderStatus',
        'public-api/operational-api.controller.ts getShipment',
        'public-api/operational-api.controller.ts getTask',
        'public-api/operational-api.controller.ts listMyTasks',
        'public-api/operational-api.controller.ts listPurchaseOrders',
        'public-api/operational-api.controller.ts listQuotations',
        'public-api/operational-api.controller.ts listSalesOrders',
        'public-api/operational-api.controller.ts listShipments',
        'public-api/public-api.controller.ts createRfq',
        'public-api/public-api.controller.ts getCompany',
        'public-api/public-api.controller.ts getProduct',
        'public-api/public-api.controller.ts getRfq',
        'public-api/public-api.controller.ts listCompanies',
        'public-api/public-api.controller.ts listProducts',
        'public-api/public-api.controller.ts listRfqs',
        'public-api/service-principal-read.controller.ts customerDocuments',
        'public-api/service-principal-read.controller.ts customerBalances',
        'public-api/service-principal-read.controller.ts shipmentDocuments',
        'public-api/service-principal-read.controller.ts shipmentDocumentPdf',
      ].sort(),
    );
  });

  it('rejects token and account management outside an administrator session', () => {
    const controller = new ServiceAccountsController({ list: jest.fn() } as never);
    const admin = { ...service, principalType: 'human' as const };
    expect(() =>
      controller.list(admin, { authContext: { source: 'api_token' } } as never),
    ).toThrow(ForbiddenException);
    expect(() =>
      controller.list(service, { authContext: { source: 'session' } } as never),
    ).toThrow(ForbiddenException);
    expect(() =>
      controller.list(admin, { authContext: { source: 'session' } } as never),
    ).not.toThrow();
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

/** The handler name following each @AllowServicePrincipal in a controller file. */
function markedRoutes(file: string): string[] {
  const relative = file.slice(join(__dirname, '..').length + 1).replace(/\\/g, '/');
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const routes: string[] = [];
  lines.forEach((line, index) => {
    if (line.trim() !== '@AllowServicePrincipal()') return;
    for (let next = index + 1; next < lines.length; next += 1) {
      const match = lines[next]!.match(/^\s*(?:async\s+)?([A-Za-z]\w*)\(/);
      if (match && !lines[next]!.trim().startsWith('@')) {
        routes.push(`${relative} ${match[1]}`);
        return;
      }
    }
  });
  return routes;
}
