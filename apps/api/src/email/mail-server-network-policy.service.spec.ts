import {
  MailServerNetworkPolicyError,
  MailServerNetworkPolicyService,
  type MailServerDnsResolver,
  type MailServerPrivateAllowlistSource,
} from './mail-server-network-policy.service';

type Answers = {
  a?: readonly (string | { address: string; ttl?: number })[];
  aaaa?: readonly (string | { address: string; ttl?: number })[];
  cname?: readonly string[];
};

class FixtureResolver implements MailServerDnsResolver {
  readonly calls: string[] = [];

  constructor(
    private answers: Record<string, Answers>,
    private readonly failures: Record<string, Error & { code?: string }> = {},
  ) {}

  replace(hostname: string, answers: Answers): void {
    this.answers[hostname] = answers;
  }

  resolve4(hostname: string) {
    return Promise.resolve().then(() => this.answer(hostname, 'a'));
  }

  resolve6(hostname: string) {
    return Promise.resolve().then(() => this.answer(hostname, 'aaaa'));
  }

  resolveCname(hostname: string) {
    return Promise.resolve().then(
      () => this.answer(hostname, 'cname') as readonly string[],
    );
  }

  private answer(hostname: string, kind: keyof Answers) {
    this.calls.push(`${kind}:${hostname}`);
    const failure = this.failures[`${kind}:${hostname}`];
    if (failure) throw failure;
    return this.answers[hostname]?.[kind] ?? [];
  }
}

const noPrivateRules: MailServerPrivateAllowlistSource = () => undefined;

function service(
  answers: Record<string, Answers>,
  allowlist: unknown = undefined,
): { policy: MailServerNetworkPolicyService; resolver: FixtureResolver } {
  const resolver = new FixtureResolver(answers);
  return {
    policy: new MailServerNetworkPolicyService(resolver, () =>
      allowlist === undefined
        ? undefined
        : typeof allowlist === 'string'
          ? allowlist
          : JSON.stringify(allowlist),
    ),
    resolver,
  };
}

async function expectCode(
  operation: Promise<unknown>,
  code: MailServerNetworkPolicyError['code'],
): Promise<void> {
  await expect(operation).rejects.toMatchObject({
    name: 'MailServerNetworkPolicyError',
    code,
    message: 'Mail server endpoint is not allowed by network policy',
  });
}

describe('MailServerNetworkPolicyService', () => {
  it('normalizes a public hostname and deterministically pins all-address DNS', async () => {
    const { policy } = service({
      'mail.example.com': {
        a: [
          { address: '8.8.8.8', ttl: 60 },
          { address: '1.1.1.1', ttl: 30 },
        ],
        aaaa: ['2606:4700:4700::1111'],
      },
    });

    await expect(
      policy.resolveForConnection({
        hostname: 'MAIL.Example.COM.',
        port: 465,
        purpose: 'smtp_implicit_tls',
      }),
    ).resolves.toEqual({
      hostname: 'mail.example.com',
      port: 465,
      purpose: 'smtp_implicit_tls',
      pinnedAddress: '1.1.1.1',
      family: 4,
      addressClass: 'public',
      tlsServername: 'mail.example.com',
    });
  });

  it.each([
    ['smtp_implicit_tls', 587],
    ['smtp_starttls', 465],
    ['imap_implicit_tls', 143],
    ['imap_implicit_tls', 995],
  ] as const)(
    'blocks purpose-specific public port mismatch for %s:%s',
    async (purpose, port) => {
      const { policy } = service({
        'mail.example.com': { a: ['8.8.4.4'] },
      });
      await expectCode(
        policy.resolveForConnection({
          hostname: 'mail.example.com',
          port,
          purpose,
        }),
        'MAIL_SERVER_PUBLIC_PORT_BLOCKED',
      );
    },
  );

  it('inspects every CNAME hop and every A/AAAA answer', async () => {
    const { policy, resolver } = service({
      'mail.example.com': { cname: ['edge.example.net'], a: ['8.8.8.8'] },
      'edge.example.net': {
        cname: ['final.example.net'],
        aaaa: ['2606:4700:4700::1111'],
      },
      'final.example.net': { a: ['1.1.1.1'] },
    });

    await expect(
      policy.resolveForConnection({
        hostname: 'mail.example.com',
        port: 993,
        purpose: 'imap_implicit_tls',
      }),
    ).resolves.toMatchObject({ pinnedAddress: '1.1.1.1' });
    expect(resolver.calls).toEqual(
      expect.arrayContaining([
        'a:mail.example.com',
        'aaaa:mail.example.com',
        'cname:mail.example.com',
        'a:edge.example.net',
        'aaaa:edge.example.net',
        'cname:edge.example.net',
        'a:final.example.net',
        'aaaa:final.example.net',
        'cname:final.example.net',
      ]),
    );
  });

  it('rejects mixed public/private answers and CNAME rebinding targets', async () => {
    const { policy } = service({
      'mail.example.com': {
        a: ['8.8.8.8'],
        cname: ['inside.example.com'],
      },
      'inside.example.com': { a: ['10.0.0.8'] },
    });
    await expectCode(
      policy.resolveForConnection({
        hostname: 'mail.example.com',
        port: 465,
        purpose: 'smtp_implicit_tls',
      }),
      'MAIL_SERVER_MIXED_ADDRESS_CLASSES',
    );
  });

  it('re-resolves on every connection and rejects a later rebinding answer', async () => {
    const { policy, resolver } = service({
      'mail.example.com': { a: ['8.8.8.8'] },
    });
    await expect(
      policy.resolveForConnection({
        hostname: 'mail.example.com',
        port: 587,
        purpose: 'smtp_starttls',
      }),
    ).resolves.toMatchObject({ pinnedAddress: '8.8.8.8' });

    resolver.replace('mail.example.com', { a: ['127.0.0.1'] });
    await expectCode(
      policy.resolveForConnection({
        hostname: 'mail.example.com',
        port: 587,
        purpose: 'smtp_starttls',
      }),
      'MAIL_SERVER_ADDRESS_BLOCKED',
    );
  });

  it('allows an exact private hostname/purpose/port only inside configured CIDRs', async () => {
    const allowlist = [
      {
        hostname: 'Mail.Internal.Example.',
        purpose: 'smtp_starttls',
        port: 2525,
        cidrs: ['10.42.0.0/16', 'fd12:3456::/32'],
      },
    ];
    const { policy } = service(
      {
        'mail.internal.example': {
          a: ['10.42.1.9'],
          aaaa: ['fd12:3456::9'],
        },
      },
      allowlist,
    );

    await expect(
      policy.resolveForConnection({
        hostname: 'mail.internal.example',
        port: 2525,
        purpose: 'smtp_starttls',
      }),
    ).resolves.toMatchObject({
      pinnedAddress: '10.42.1.9',
      addressClass: 'private',
      tlsServername: 'mail.internal.example',
    });
  });

  it('rejects private allowlist escape by any DNS answer', async () => {
    const allowlist = [
      {
        hostname: 'mail.internal.example',
        purpose: 'imap_implicit_tls',
        port: 1993,
        cidrs: ['10.42.0.0/16'],
      },
    ];
    const { policy } = service(
      {
        'mail.internal.example': { a: ['10.42.1.9', '10.43.1.9'] },
      },
      allowlist,
    );
    await expectCode(
      policy.resolveForConnection({
        hostname: 'mail.internal.example',
        port: 1993,
        purpose: 'imap_implicit_tls',
      }),
      'MAIL_SERVER_PRIVATE_CIDR_ESCAPE',
    );
  });

  it.each([
    ['wrong.example.com', 'smtp_starttls', 2525],
    ['mail.internal.example', 'smtp_implicit_tls', 2525],
    ['mail.internal.example', 'smtp_starttls', 2526],
  ] as const)(
    'requires an exact private rule for %s %s %s',
    async (hostname, purpose, port) => {
      const allowlist = [
        {
          hostname: 'mail.internal.example',
          purpose: 'smtp_starttls',
          port: 2525,
          cidrs: ['10.42.0.0/16'],
        },
      ];
      const { policy } = service(
        { [hostname]: { a: ['10.42.1.9'] } },
        allowlist,
      );
      await expectCode(
        policy.resolveForConnection({ hostname, port, purpose }),
        'MAIL_SERVER_PRIVATE_RULE_REQUIRED',
      );
    },
  );

  it.each([
    '0.0.0.0',
    '127.0.0.1',
    '169.254.169.254',
    '100.100.100.200',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fd00:ec2::254',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
  ])('blocks reserved, metadata or transition address %s', async (address) => {
    const { policy } = service({
      'mail.example.com': { [address.includes(':') ? 'aaaa' : 'a']: [address] },
    });
    await expectCode(
      policy.resolveForConnection({
        hostname: 'mail.example.com',
        port: 993,
        purpose: 'imap_implicit_tls',
      }),
      'MAIL_SERVER_ADDRESS_BLOCKED',
    );
  });

  it('pins a canonical public IPv6 address when no IPv4 answer exists', async () => {
    const { policy } = service({
      'mail.example.com': { aaaa: ['2606:4700:4700:0:0:0:0:1111'] },
    });
    await expect(
      policy.resolveForConnection({
        hostname: 'mail.example.com',
        port: 993,
        purpose: 'imap_implicit_tls',
      }),
    ).resolves.toMatchObject({
      pinnedAddress: '2606:4700:4700::1111',
      family: 6,
    });
  });

  it('fails closed on a CNAME loop, excessive depth, or multiple targets', async () => {
    const loop = service({
      'mail.example.com': { cname: ['loop.example.com'] },
      'loop.example.com': { cname: ['mail.example.com'] },
    }).policy;
    await expectCode(
      loop.resolveForConnection({
        hostname: 'mail.example.com',
        port: 465,
        purpose: 'smtp_implicit_tls',
      }),
      'MAIL_SERVER_DNS_CNAME_LOOP',
    );

    const chain: Record<string, Answers> = {};
    for (let index = 0; index <= 8; index += 1) {
      chain[`hop${index}.example.com`] = {
        cname: [`hop${index + 1}.example.com`],
      };
    }
    const depth = service(chain).policy;
    await expectCode(
      depth.resolveForConnection({
        hostname: 'hop0.example.com',
        port: 465,
        purpose: 'smtp_implicit_tls',
      }),
      'MAIL_SERVER_DNS_CNAME_DEPTH',
    );

    const ambiguous = service({
      'mail.example.com': {
        cname: ['a.example.com', 'b.example.com'],
      },
    }).policy;
    await expectCode(
      ambiguous.resolveForConnection({
        hostname: 'mail.example.com',
        port: 465,
        purpose: 'smtp_implicit_tls',
      }),
      'MAIL_SERVER_DNS_AMBIGUOUS_CNAME',
    );
  });

  it.each([
    '{not-json',
    JSON.stringify({ hostname: 'mail.internal.example' }),
    JSON.stringify([
      {
        hostname: 'mail.internal.example',
        purpose: 'smtp_starttls',
        port: 2525,
        cidrs: ['10.42.1.1/16'],
      },
    ]),
    JSON.stringify([
      {
        hostname: 'mail.internal.example',
        purpose: 'smtp_starttls',
        port: 2525,
        cidrs: ['0.0.0.0/0'],
      },
    ]),
  ])(
    'fails closed on malformed private policy without leaking it: %s',
    async (raw) => {
      const resolver = new FixtureResolver({
        'mail.example.com': { a: ['8.8.8.8'] },
      });
      const policy = new MailServerNetworkPolicyService(resolver, () => raw);
      await expectCode(
        policy.resolveForConnection({
          hostname: 'mail.example.com',
          port: 465,
          purpose: 'smtp_implicit_tls',
        }),
        'MAIL_SERVER_PRIVATE_POLICY_INVALID',
      );
    },
  );

  it('maps raw resolver errors to a stable generic policy error', async () => {
    const raw = Object.assign(
      new Error('resolver leaked internal DNS details'),
      {
        code: 'ESERVFAIL',
      },
    );
    const resolver = new FixtureResolver(
      { 'mail.example.com': {} },
      { 'a:mail.example.com': raw },
    );
    const policy = new MailServerNetworkPolicyService(resolver, noPrivateRules);
    const operation = policy.resolveForConnection({
      hostname: 'mail.example.com',
      port: 465,
      purpose: 'smtp_implicit_tls',
    });
    await expectCode(operation, 'MAIL_SERVER_DNS_FAILED');
    await operation.catch((error: unknown) => {
      expect(String(error)).not.toContain('internal DNS details');
    });
  });

  it.each([
    ['localhost', 'MAIL_SERVER_HOSTNAME_INVALID'],
    ['127.0.0.1', 'MAIL_SERVER_HOSTNAME_INVALID'],
    ['metadata.google.internal', 'MAIL_SERVER_ADDRESS_BLOCKED'],
    ['mail.example.com', 'MAIL_SERVER_PORT_INVALID', 0],
  ] as const)(
    'rejects malformed or metadata input %s',
    async (hostname, code, port = 465) => {
      const { policy } = service({});
      await expectCode(
        policy.resolveForConnection({
          hostname,
          port,
          purpose: 'smtp_implicit_tls',
        }),
        code,
      );
    },
  );
});
