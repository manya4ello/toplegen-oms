import {
  hashPassword,
  verifyPassword,
  resolvePermissions,
  areKnownRoles,
  buildBootstrapAuthUser,
  toAuthUser,
  cloneDefaultAuthRoles,
  DEFAULT_ROLE_CATALOG,
} from './auth.seed';

describe('hashPassword', () => {
  it('returns a bcrypt hash string', () => {
    const hash = hashPassword('secret');
    expect(hash).toMatch(/^\$2[ab]\$\d+\$/);
  });

  it('produces a hash that verifies correctly', () => {
    const hash = hashPassword('password');
    expect(verifyPassword('password', hash)).toBe(true);
  });

  it('different inputs produce different hashes', () => {
    expect(hashPassword('a')).not.toBe(hashPassword('b'));
  });
});

describe('resolvePermissions', () => {
  const catalog = cloneDefaultAuthRoles();

  it('returns empty array for empty roles', () => {
    expect(resolvePermissions([], catalog)).toEqual([]);
  });

  it('returns permissions for a single role', () => {
    const perms = resolvePermissions(['director'], catalog);
    expect(perms).toContain('dashboard.read');
    expect(perms).toContain('settings.manage');
  });

  it('deduplicates permissions across roles', () => {
    const perms = resolvePermissions(['director', 'sales_manager'], catalog);
    const unique = new Set(perms);
    expect(perms.length).toBe(unique.size);
  });

  it('merges permissions from multiple roles', () => {
    const directorPerms = resolvePermissions(['director'], catalog);
    const salesPerms = resolvePermissions(['sales_manager'], catalog);
    const combined = resolvePermissions(['director', 'sales_manager'], catalog);
    const expectedSet = new Set([...directorPerms, ...salesPerms]);
    expect(new Set(combined)).toEqual(expectedSet);
  });

  it('ignores unknown role codes', () => {
    const perms = resolvePermissions(['nonexistent_role'], catalog);
    expect(perms).toEqual([]);
  });
});

describe('areKnownRoles', () => {
  const catalog = cloneDefaultAuthRoles();

  it('returns true for valid roles', () => {
    expect(areKnownRoles(['director', 'sales_manager'], catalog)).toBe(true);
  });

  it('returns false if any role is unknown', () => {
    expect(areKnownRoles(['director', 'made_up_role'], catalog)).toBe(false);
  });

  it('returns true for empty array', () => {
    expect(areKnownRoles([], catalog)).toBe(true);
  });

  it('returns true for system_admin', () => {
    expect(areKnownRoles(['system_admin'], catalog)).toBe(true);
  });
});

describe('buildBootstrapAuthUser', () => {
  const catalog = cloneDefaultAuthRoles();

  it('uses env vars when set', () => {
    process.env.AUTH_BOOTSTRAP_LOGIN = 'testadmin';
    process.env.AUTH_BOOTSTRAP_PASSWORD = 'testpass';
    process.env.AUTH_BOOTSTRAP_ROLES = 'system_admin';

    const user = buildBootstrapAuthUser(catalog);

    expect(user.login).toBe('testadmin');
    expect(verifyPassword('testpass', user.passwordHash)).toBe(true);
    expect(user.roles).toEqual(['system_admin']);
    expect(user.isActive).toBe(true);

    delete process.env.AUTH_BOOTSTRAP_LOGIN;
    delete process.env.AUTH_BOOTSTRAP_PASSWORD;
    delete process.env.AUTH_BOOTSTRAP_ROLES;
  });

  it('falls back to defaults when env vars are absent', () => {
    delete process.env.AUTH_BOOTSTRAP_LOGIN;
    delete process.env.AUTH_BOOTSTRAP_PASSWORD;
    delete process.env.AUTH_BOOTSTRAP_ROLES;

    const user = buildBootstrapAuthUser(catalog);

    expect(user.login).toBe('admin');
    expect(verifyPassword('admin123', user.passwordHash)).toBe(true);
    expect(user.roles).toContain('system_admin');
  });

  it('generates a valid UUID for id', () => {
    const user = buildBootstrapAuthUser(catalog);
    expect(user.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('resolves permissions from roles', () => {
    process.env.AUTH_BOOTSTRAP_ROLES = 'system_admin';
    const user = buildBootstrapAuthUser(catalog);
    expect(user.permissions.length).toBeGreaterThan(0);
    delete process.env.AUTH_BOOTSTRAP_ROLES;
  });

  it('supports multiple comma-separated roles', () => {
    process.env.AUTH_BOOTSTRAP_ROLES = 'system_admin,director';
    const user = buildBootstrapAuthUser(catalog);
    expect(user.roles).toContain('system_admin');
    expect(user.roles).toContain('director');
    delete process.env.AUTH_BOOTSTRAP_ROLES;
  });
});

describe('toAuthUser', () => {
  it('converts seed record to AuthUser shape', () => {
    const catalog = cloneDefaultAuthRoles();
    const seed = buildBootstrapAuthUser(catalog);
    const user = toAuthUser(seed);

    expect(user.id).toBe(seed.id);
    expect(user.login).toBe(seed.login);
    expect(user.roles).toEqual(seed.roles);
    expect(user.permissions).toEqual(seed.permissions);
  });

  it('does not expose passwordHash', () => {
    const catalog = cloneDefaultAuthRoles();
    const seed = buildBootstrapAuthUser(catalog);
    const user = toAuthUser(seed);
    expect(user).not.toHaveProperty('passwordHash');
  });

  it('returns copies of arrays, not references', () => {
    const catalog = cloneDefaultAuthRoles();
    const seed = buildBootstrapAuthUser(catalog);
    const user = toAuthUser(seed);

    user.roles.push('injected');
    expect(seed.roles).not.toContain('injected');
  });
});

describe('DEFAULT_ROLE_CATALOG', () => {
  it('contains system_admin role', () => {
    const role = DEFAULT_ROLE_CATALOG.find((r) => r.code === 'system_admin');
    expect(role).toBeDefined();
    expect(role?.isSystem).toBe(true);
  });

  it('all roles have non-empty permissions', () => {
    for (const role of DEFAULT_ROLE_CATALOG) {
      expect(role.permissions.length).toBeGreaterThan(0);
    }
  });

  it('system_admin has users.manage permission', () => {
    const admin = DEFAULT_ROLE_CATALOG.find((r) => r.code === 'system_admin');
    expect(admin?.permissions).toContain('users.manage');
    expect(admin?.permissions).toContain('settings.manage');
  });

  it('keeps personal and organization mailbox management as separate permissions', () => {
    const admin = DEFAULT_ROLE_CATALOG.find((r) => r.code === 'system_admin');
    const director = DEFAULT_ROLE_CATALOG.find((r) => r.code === 'director');
    const salesManager = DEFAULT_ROLE_CATALOG.find(
      (r) => r.code === 'sales_manager',
    );

    expect(admin?.permissions).toEqual(
      expect.arrayContaining([
        'email.connections.personal.manage',
        'email.connections.organization.manage',
      ]),
    );
    expect(director?.permissions).toEqual(
      expect.arrayContaining([
        'email.connections.personal.manage',
        'email.connections.organization.manage',
      ]),
    );
    expect(salesManager?.permissions).toContain(
      'email.connections.personal.manage',
    );
    expect(salesManager?.permissions).not.toContain(
      'email.connections.organization.manage',
    );
  });

  it('grants quotation approval only to the three commercial authority roles', () => {
    const rolesWithApproval = DEFAULT_ROLE_CATALOG
      .filter((role) => role.permissions.includes('quotation.approve' as never))
      .map((role) => role.code)
      .sort();

    expect(rolesWithApproval).toEqual([
      'commercial_director',
      'director',
      'system_admin',
    ]);
    expect(
      DEFAULT_ROLE_CATALOG.find((role) => role.code === 'sales_manager')
        ?.permissions,
    ).not.toContain('quotation.approve');
  });

  it('lets only the four warehouse-acting roles change stock', () => {
    // Looking at the warehouse and writing stock off are different jobs, and
    // until inventory.write existed they were the same permission.
    const rolesWithWrite = DEFAULT_ROLE_CATALOG.filter((role) =>
      role.permissions.includes('inventory.write' as never),
    )
      .map((role) => role.code)
      .sort();

    expect(rolesWithWrite).toEqual([
      'director',
      'logistician',
      'purchaser',
      'system_admin',
    ]);
  });

  it('keeps the four roles that only look at the warehouse able to look', () => {
    for (const code of [
      'commercial_director',
      'sales_manager',
      'accountant',
      'technologist',
    ]) {
      const role = DEFAULT_ROLE_CATALOG.find((r) => r.code === code);
      expect(role?.permissions).toContain('inventory.read');
      expect(role?.permissions).not.toContain('inventory.write');
    }
  });

  it('never grants a write over the warehouse without the read', () => {
    for (const role of DEFAULT_ROLE_CATALOG) {
      if (role.permissions.includes('inventory.write' as never)) {
        expect(role.permissions).toContain('inventory.read');
      }
    }
  });
});
