import type { AuthUser } from '../../auth/auth.types';
import {
  CompanyMatcherService,
  parseSenderMailbox,
} from './company-matcher.service';

const actor = {
  id: 'reader',
  tenantId: 'tenant-a',
  roles: ['sales_manager'],
  permissions: ['companies.read'],
} as AuthUser;
const contact = (id: string, companyId = 'a') => ({
  id,
  fullName: id,
  email: 'buyer@example.com',
  companyId,
  company: { id: companyId, displayName: `Company ${companyId}` },
});
const channel = (id: string, companyId = 'a') => ({
  id,
  externalId: 'buyer@example.com',
  companyId,
  company: { id: companyId, displayName: `Company ${companyId}` },
});
function harness(contacts: unknown[][] = [], channels: unknown[][] = []) {
  const findContacts = jest
    .fn()
    .mockImplementation(async () => contacts.shift() ?? []);
  const findChannels = jest
    .fn()
    .mockImplementation(async () => channels.shift() ?? []);
  const tx = {
    crmContact: { findMany: findContacts },
    crmCompanyChannel: { findMany: findChannels },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn().mockImplementation(async (fn) => fn(tx)),
  };
  return {
    service: new CompanyMatcherService(
      prisma as never,
      { getTenantId: () => 'tenant-a' } as never,
    ),
    prisma,
    findContacts,
    findChannels,
  };
}

describe('CompanyMatcherService admitted sender advisory evidence', () => {
  it.each([
    'buyer@example.com',
    ' Buyer@EXAMPLE.COM ',
    'Buyer Name <Buyer@EXAMPLE.COM>',
    '"Doe, Buyer" <buyer@example.com>',
  ])('parses one mailbox %s', (value) => {
    expect(parseSenderMailbox(value)).toEqual({
      address: 'buyer@example.com',
      domain: 'example.com',
    });
  });
  it('normalizes an international domain with the built-in domain parser', () => {
    expect(parseSenderMailbox('buyer@пример.рф')).toEqual({
      address: 'buyer@xn--e1afmkfd.xn--p1ai',
      domain: 'xn--e1afmkfd.xn--p1ai',
    });
  });
  it.each([
    'a@example.com,b@example.com',
    'a@example.com; b@example.com',
    'a@example.com <b@example.com>',
    'Buyer',
    'buyer@@example.com',
    'buyer@example.com\nBcc:x@evil.com',
    'buyer@-bad.com',
    '<buyer@example.com>',
    'buyer@a..com',
  ])('rejects ambiguous/malformed metadata %s', (value) => {
    expect(parseSenderMailbox(value)).toBeNull();
  });
  it('returns no CRM fields or counts without actual company permission', async () => {
    const h = harness([[contact('private')]]);
    const result = await h.service.matchSender('buyer@example.com', {
      ...actor,
      permissions: [],
    });
    expect(result).toEqual({
      schemaVersion: 1,
      senderHash: expect.any(String),
      status: 'not_evaluated',
      reason: 'companies_permission_required',
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it('retains duplicate exact contacts even within one company', async () => {
    const h = harness([[contact('b'), contact('a')]], [[channel('mail')]]);
    expect(
      await h.service.matchSender('buyer@example.com', actor),
    ).toMatchObject({
      status: 'ambiguous',
      method: 'exact',
      candidates: [{ contactId: 'a' }, { contactId: 'b' }],
    });
  });
  it('merges exact company channel evidence without inventing a second company', async () => {
    const h = harness([[contact('person')]], [[channel('mail')]]);
    expect(
      await h.service.matchSender('Buyer <buyer@example.com>', actor),
    ).toMatchObject({
      status: 'matched',
      method: 'exact',
      candidates: [
        {
          companyId: 'a',
          contactId: 'person',
          email: 'buyer@example.com',
          matchedBy: ['contact_email', 'company_email'],
        },
      ],
    });
  });
  it('leaves a shared strict domain ambiguous and never selects a domain contact', async () => {
    const h = harness(
      [[], [contact('other-a'), contact('other-b', 'b')]],
      [[], []],
    );
    expect(await h.service.matchSender('new@example.com', actor)).toMatchObject(
      {
        status: 'ambiguous',
        method: 'domain',
        candidates: [
          { companyId: 'a', contactId: null, contactName: null, email: null },
          { companyId: 'b', contactId: null, email: null },
        ],
      },
    );
  });
  it('does not strip plus tags or infer parent domains', async () => {
    const h = harness([[], []], [[], []]);
    expect(
      await h.service.matchSender('buyer+quote@sub.example.com', actor),
    ).toMatchObject({ status: 'not_found', candidates: [] });
    expect(h.findContacts.mock.calls[0][0].where.email).toEqual({
      equals: 'buyer+quote@sub.example.com',
      mode: 'insensitive',
    });
    expect(h.findContacts.mock.calls[1][0].where.email).toEqual({
      endsWith: '@sub.example.com',
      mode: 'insensitive',
    });
  });
  it('checks canonical visibility and both tenant relations before every limit', async () => {
    const h = harness([[], []], [[], []]);
    await h.service.matchSender('buyer@example.com', actor);
    for (const [query] of h.findContacts.mock.calls)
      expect(query).toMatchObject({
        where: {
          isActive: true,
          company: {
            tenantId: 'tenant-a',
            isActive: true,
            managerUserId: 'reader',
          },
        },
        take: 100,
      });
    for (const [query] of h.findChannels.mock.calls)
      expect(query).toMatchObject({
        where: {
          tenantId: 'tenant-a',
          isActive: true,
          platform: 'email',
          company: {
            tenantId: 'tenant-a',
            isActive: true,
            managerUserId: 'reader',
          },
        },
        take: 100,
      });
  });
  it('does not guess a domain winner after exact-stage saturation and caps returned candidates', async () => {
    const h = harness([
      Array.from({ length: 100 }, (_, n) =>
        contact(String(n).padStart(3, '0')),
      ),
    ]);
    const result = await h.service.matchSender('buyer@example.com', actor);
    expect(result).toMatchObject({
      status: 'ambiguous',
      method: 'exact',
      truncated: true,
      reason: 'sender_scan_limit',
      retrievedRows: 100,
    });
    expect('candidates' in result && result.candidates).toHaveLength(5);
    expect(h.findContacts).toHaveBeenCalledTimes(1);
    expect(h.findChannels).not.toHaveBeenCalled();
  });
  it('caps each combined contact/channel stage at 100 rows', async () => {
    const h = harness(
      [[contact('one')]],
      [Array.from({ length: 99 }, (_, n) => channel(String(n), String(n)))],
    );
    expect(
      await h.service.matchSender('buyer@example.com', actor),
    ).toMatchObject({ truncated: true, retrievedRows: 100 });
    expect(h.findChannels.mock.calls[0][0].take).toBe(99);
  });
  it('does not use an unrelated suffix as domain evidence', async () => {
    const h = harness(
      [[], [{ ...contact('wrong'), email: 'buyer@notexample.com' }]],
      [[], []],
    );
    expect(await h.service.matchSender('new@example.com', actor)).toMatchObject(
      { status: 'not_found', candidates: [] },
    );
  });
  it('labels a DB interruption unknown without candidate guessing', async () => {
    const h = harness();
    h.prisma.$transaction.mockRejectedValue({
      code: 'P2010',
      meta: { code: '57014' },
    });
    expect(
      await h.service.matchSender('buyer@example.com', actor),
    ).toMatchObject({
      status: 'unknown',
      reason: 'query_timeout',
      candidates: [],
    });
  });
  it('rejects an actor outside the active tenant', async () => {
    const h = harness();
    await expect(
      h.service.matchSender('buyer@example.com', {
        ...actor,
        tenantId: 'foreign',
      }),
    ).rejects.toThrow('active tenant');
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('R2 strict sender metadata regressions', () => {
  it.each([
    'buyer@example.com/path',
    'buyer@example.com?x',
    'buyer@example.com#x',
    'buyer@example.com\\evil',
    'buyer@%65xample.com',
    'One, Two <buyer@example.com>',
    'Group: <buyer@example.com>',
    '"Unclosed <buyer@example.com>',
    'Unbalanced" <buyer@example.com>',
  ])(
    'rejects malformed raw metadata without a CRM read: %s',
    async (sender) => {
      const h = harness([[contact('known')]]);
      expect(parseSenderMailbox(sender)).toBeNull();
      expect(await h.service.matchSender(sender, actor)).toMatchObject({
        status: 'unknown',
        reason: 'invalid_sender_mailbox',
        candidates: [],
      });
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it.each(['buyer@пример.рф', 'buyer@xn--e1afmkfd.xn--p1ai'])(
    'matches Unicode and ASCII contact/channel representations exactly: %s',
    async (sender) => {
      const h = harness();
      const matches = (
        where: Record<string, any>,
        field: string,
        value: string,
      ): boolean => {
        if (where.OR)
          return where.OR.some((part: Record<string, any>) =>
            matches(part, field, value),
          );
        const filter = where[field];
        const normalized = value.toLowerCase();
        return filter.in
          ? filter.in.includes(normalized)
          : filter.equals
            ? normalized === filter.equals
            : normalized.endsWith(filter.endsWith);
      };
      h.findContacts.mockImplementation(async (query) =>
        matches(query.where, 'email', 'buyer@пример.рф')
          ? [{ ...contact('unicode'), email: 'buyer@пример.рф' }]
          : [],
      );
      h.findChannels.mockImplementation(async (query) =>
        matches(query.where, 'externalId', 'buyer@xn--e1afmkfd.xn--p1ai')
          ? [{ ...channel('ascii'), externalId: 'buyer@xn--e1afmkfd.xn--p1ai' }]
          : [],
      );
      expect(await h.service.matchSender(sender, actor)).toMatchObject({
        status: 'matched',
        method: 'exact',
        retrievedRows: 2,
        candidates: [
          {
            contactId: 'unicode',
            matchedBy: ['contact_email', 'company_email'],
          },
        ],
      });
      expect(h.findContacts.mock.calls[0][0].where.email).toEqual({
        in: ['buyer@xn--e1afmkfd.xn--p1ai', 'buyer@пример.рф'],
        mode: 'insensitive',
      });
      expect(h.findContacts).toHaveBeenCalledTimes(1);
    },
  );
  it('keeps Unicode domain predicates strict and shared evidence ambiguous', async () => {
    const h = harness();
    const rows = [
      { ...contact('one'), email: 'other@пример.рф' },
      { ...contact('two', 'b'), email: 'other@xn--e1afmkfd.xn--p1ai' },
      { ...contact('foreign', 'foreign'), email: 'other@notпример.рф' },
    ];
    h.findContacts.mockImplementation(async (query) =>
      rows.filter((entry) => {
        const filters = query.where.OR?.map(
          (part: Record<string, any>) => part.email,
        ) ?? [query.where.email];
        return filters.some((filter: Record<string, any>) =>
          filter.in
            ? filter.in.includes(entry.email)
            : filter.equals
              ? filter.equals === entry.email
              : entry.email.endsWith(filter.endsWith),
        );
      }),
    );
    const result = await h.service.matchSender('new@пример.рф', actor);
    expect(result).toMatchObject({
      status: 'ambiguous',
      method: 'domain',
      retrievedRows: 2,
      candidates: [
        { companyId: 'a', contactId: null },
        { companyId: 'b', contactId: null },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('foreign');
    expect(h.findContacts.mock.calls[1][0].where.OR).toEqual([
      { email: { endsWith: '@xn--e1afmkfd.xn--p1ai', mode: 'insensitive' } },
      { email: { endsWith: '@пример.рф', mode: 'insensitive' } },
    ]);
  });
});

describe('R2 sender shared budget includes acquired-connection waits', () => {
  it('bounds two legal pool waits and enforces the dynamically configured SQL timeout', async () => {
    let now = 0,
      timeout = 0,
      reads = 0;
    const configured: number[] = [];
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const query = async () => {
      reads += 1;
      now += Math.min(950, timeout);
      if (timeout < 950) throw { code: 'P2010', meta: { code: '57014' } };
      return [];
    };
    const tx = {
      $queryRaw: async (_sql: unknown, value: string) => {
        timeout = Number(value);
        configured.push(timeout);
        return [];
      },
      crmContact: { findMany: query },
      crmCompanyChannel: { findMany: query },
    };
    const prisma = {
      connectionEnabled: true,
      $transaction: async (fn: (client: typeof tx) => unknown) => {
        now += 900;
        return fn(tx);
      },
    };
    const service = new CompanyMatcherService(
      prisma as never,
      { getTenantId: () => 'tenant-a' } as never,
    );
    try {
      const result = await service.matchSender('buyer@example.com', actor);
      expect({ elapsedMs: now, statementTimeouts: configured, reads }).toEqual({
        elapsedMs: 3000,
        statementTimeouts: [1000, 250],
        reads: 2,
      });
      expect(result).toMatchObject({
        status: 'unknown',
        reason: 'query_timeout',
        candidates: [],
      });
    } finally {
      clock.mockRestore();
    }
  });
  it('refuses an acquired callback after budget expiry before any CRM query', async () => {
    let now = 0;
    const h = harness();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    h.prisma.$transaction.mockImplementation(async (fn) => {
      now = 3001;
      return fn({
        $queryRaw: jest.fn().mockResolvedValue([]),
        crmContact: { findMany: h.findContacts },
        crmCompanyChannel: { findMany: h.findChannels },
      });
    });
    try {
      expect(
        await h.service.matchSender('buyer@example.com', actor),
      ).toMatchObject({ status: 'unknown', reason: 'retrieval_budget' });
      expect(h.findContacts).not.toHaveBeenCalled();
      expect(h.findChannels).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});
