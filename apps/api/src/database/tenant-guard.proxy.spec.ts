import { PrismaService } from './prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import {
  createTenantGuardProxy,
  MODEL_DELEGATE_PROPS,
  TENANT_GUARD_ROUTED_PROPS,
  tenantGuardGlobalEnabled,
  wrapPrismaServiceWithTenantGuard,
} from './tenant-guard.proxy';

type InjectFn = (
  model: string,
  operation: string,
  args: Record<string, unknown>,
) => Record<string, unknown>;

const injectOn =
  (svc: PrismaService): InjectFn =>
  (model, operation, args) =>
    (svc as unknown as { injectTenantId: InjectFn }).injectTenantId(
      model,
      operation,
      args,
    );

describe('createTenantGuardProxy', () => {
  const routed: ReadonlySet<string> = new Set(['authUser', '$transaction']);

  it('routes listed props to the guarded client', () => {
    const guardedDelegate = { count: jest.fn() };
    const base = { authUser: { count: jest.fn() } };
    const proxy = createTenantGuardProxy(
      base,
      { authUser: guardedDelegate },
      routed,
    );
    expect(proxy.authUser).toBe(guardedDelegate);
  });

  it('binds routed functions to the guarded client', () => {
    const guarded = {
      $transaction(this: unknown) {
        return this;
      },
    };
    const base = { $transaction: jest.fn() };
    const proxy = createTenantGuardProxy(base, guarded, routed);
    const tx = proxy.$transaction as () => unknown;
    expect(tx()).toBe(guarded);
    expect(base.$transaction).not.toHaveBeenCalled();
  });

  it('keeps non-routed methods on the base, bound to the base', () => {
    const base = {
      secret: 42,
      read() {
        return this.secret;
      },
    };
    const proxy = createTenantGuardProxy(base, {}, routed);
    const detached = proxy.read;
    expect(detached()).toBe(42);
  });

  it('evaluates base getters with the base as receiver (private-field safe)', () => {
    class Base {
      #flag = true;
      get flag() {
        return this.#flag;
      }
    }
    const proxy = createTenantGuardProxy(new Base(), {}, routed);
    expect(proxy.flag).toBe(true);
  });
});

describe('tenant guard routed props', () => {
  it('covers every Prisma model delegate plus $transaction', () => {
    for (const delegate of [
      'tenant',
      'authUser',
      'salesRfq',
      'salesQuotation',
      'salesOrder',
    ]) {
      expect(MODEL_DELEGATE_PROPS.has(delegate)).toBe(true);
    }
    expect(TENANT_GUARD_ROUTED_PROPS.has('$transaction')).toBe(true);
  });

  it('does not route PrismaService custom members or lifecycle hooks', () => {
    for (const member of [
      'connectIfConfigured',
      'connectionEnabled',
      'onApplicationShutdown',
      '$connect',
      '$disconnect',
      '$queryRaw',
      '$tenant',
      'lastGuardInjection',
    ]) {
      expect(TENANT_GUARD_ROUTED_PROPS.has(member)).toBe(false);
    }
  });
});

describe('wrapPrismaServiceWithTenantGuard', () => {
  it('keeps custom PrismaService members reachable and functional', () => {
    const svc = new PrismaService(new TenantContextService());
    const wrapped = wrapPrismaServiceWithTenantGuard(svc);

    // NB: no instanceof assertion — Prisma's constructor already returns its
    // own Proxy, and proxy-over-proxy breaks instanceof; nothing in app code
    // relies on it. The contract is the members below.
    expect(wrapped.connectionEnabled).toBe(false);
    expect(typeof wrapped.connectIfConfigured).toBe('function');
    expect(typeof wrapped.onApplicationShutdown).toBe('function');
    expect(wrapped.lastGuardInjection).toBeNull();
  });

  it('exposes model delegates and $transaction through the guarded client', () => {
    const svc = new PrismaService(new TenantContextService());
    const wrapped = wrapPrismaServiceWithTenantGuard(svc);

    expect(wrapped.authUser).toBeDefined();
    expect(typeof wrapped.authUser.count).toBe('function');
    expect(typeof wrapped.$transaction).toBe('function');
  });

  it('memoizes the $tenant extended client', () => {
    const svc = new PrismaService(new TenantContextService());
    expect(svc.$tenant).toBe(svc.$tenant);
  });
});

describe('PrismaService.injectTenantId (guard logic)', () => {
  it.each([
    'ExternalIntakePreview',
    'ExternalIntakeOperation',
    'ExternalIntakeSource',
    'ExternalInboundGroup',
  ])('scopes durable intake %s reads and writes', (model) => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);
    ctx.run('tenant-intake', () => {
      expect(injectOn(svc)(model, 'findMany', {}).where).toEqual({
        tenantId: 'tenant-intake',
      });
      expect(
        injectOn(svc)(model, 'create', { data: { kind: 'customer_po' } }).data,
      ).toEqual({ tenantId: 'tenant-intake', kind: 'customer_po' });
    });
  });
  it('scopes reads and records the injection inside a tenant context', () => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);

    ctx.run('tenant-a', () => {
      const args = injectOn(svc)('AuthUser', 'count', {});
      expect(args.where).toEqual({ tenantId: 'tenant-a' });
    });

    expect(svc.lastGuardInjection).toEqual({
      model: 'AuthUser',
      operation: 'count',
      tenantId: 'tenant-a',
    });
  });

  it('respects an explicit where.tenantId and records no injection', () => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);

    ctx.run('tenant-a', () => {
      const args = injectOn(svc)('AuthUser', 'findMany', {
        where: { tenantId: 'tenant-b' },
      });
      expect(args.where).toEqual({ tenantId: 'tenant-b' });
    });

    expect(svc.lastGuardInjection).toBeNull();
  });

  it('passes through outside any tenant context', () => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);

    const args = injectOn(svc)('AuthUser', 'findMany', {});
    expect(args.where).toBeUndefined();
    expect(svc.lastGuardInjection).toBeNull();
  });

  it('passes through inside runUnscoped', () => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);

    ctx.run('tenant-a', () =>
      ctx.runUnscoped(() => {
        const args = injectOn(svc)('AuthUser', 'findMany', {});
        expect(args.where).toBeUndefined();
      }),
    );
    expect(svc.lastGuardInjection).toBeNull();
  });

  it('injects tenantId into create data', () => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);

    ctx.run('tenant-a', () => {
      const args = injectOn(svc)('SalesRfq', 'create', {
        data: { title: 'x' },
      });
      expect(args.data).toEqual({ title: 'x', tenantId: 'tenant-a' });
    });
    expect(svc.lastGuardInjection).toEqual({
      model: 'SalesRfq',
      operation: 'create',
      tenantId: 'tenant-a',
    });
  });

  it('ignores models without a tenantId column', () => {
    const ctx = new TenantContextService();
    const svc = new PrismaService(ctx);

    ctx.run('tenant-a', () => {
      const args = injectOn(svc)('Tenant', 'findMany', {});
      expect(args.where).toBeUndefined();
    });
    expect(svc.lastGuardInjection).toBeNull();
  });
});

describe('tenantGuardGlobalEnabled', () => {
  const original = process.env.TENANT_GUARD_GLOBAL;

  afterEach(() => {
    if (original === undefined) delete process.env.TENANT_GUARD_GLOBAL;
    else process.env.TENANT_GUARD_GLOBAL = original;
  });

  it('is on only for the literal "true"', () => {
    delete process.env.TENANT_GUARD_GLOBAL;
    expect(tenantGuardGlobalEnabled()).toBe(false);
    process.env.TENANT_GUARD_GLOBAL = '1';
    expect(tenantGuardGlobalEnabled()).toBe(false);
    process.env.TENANT_GUARD_GLOBAL = 'true';
    expect(tenantGuardGlobalEnabled()).toBe(true);
  });
});
