import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { SettingsService } from './settings.service';
import sharp from 'sharp';

// What counts as a valid image (formats, pixel limits, truncation, size cap) is covered in
// branding-image-safety.spec.ts. This file pins the service rules around it: validation happens
// before anything is saved, values land under the right tenant, and clearing/fallbacks work.

type SettingsPatch = Parameters<SettingsService['updateCompanySettings']>[0];
type ImageField = 'logoUrl' | 'stampUrl';

const TENANT_ID = 'branding-tenant';
const SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
).toString('base64')}`;

function createHarness(
  connectionEnabled: boolean,
  tenantId = TENANT_ID,
  rows = new Map<string, string>(),
) {
  const tenant = { country: 'DE', defaultLocale: 'en', defaultCurrency: 'USD' };
  const prisma = {
    connectionEnabled,
    systemSettings: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: { tenantId: string; key: { in: string[] } };
        }) =>
          where.key.in.flatMap((key) => {
            const value = rows.get(`${where.tenantId}:${key}`);
            return value === undefined ? [] : [{ key, value }];
          }),
      ),
      upsert: jest.fn(
        async ({
          create,
        }: {
          create: { tenantId: string; key: string; value: string };
        }) => {
          rows.set(`${create.tenantId}:${create.key}`, create.value);
          return create;
        },
      ),
      deleteMany: jest.fn(
        async ({ where }: { where: { tenantId: string; key: string } }) => ({
          count: Number(rows.delete(`${where.tenantId}:${where.key}`)),
        }),
      ),
    },
    tenant: {
      findUnique: jest.fn(async () => ({ ...tenant })),
      update: jest.fn(
        async ({
          data,
        }: {
          data: { defaultLocale?: string; defaultCurrency?: string };
        }) => {
          Object.assign(tenant, data);
          return { ...tenant };
        },
      ),
    },
  };
  const service = new SettingsService(
    prisma as unknown as PrismaService,
    {
      getTenantId: () => tenantId,
    } as TenantContextService,
  );
  const writes = () =>
    prisma.systemSettings.upsert.mock.calls.length +
    prisma.systemSettings.deleteMany.mock.calls.length +
    prisma.tenant.update.mock.calls.length;
  return { service, prisma, rows, tenant, writes };
}

const logoEnv = process.env.NEXT_PUBLIC_COMPANY_LOGO_URL;
const addressEnv = process.env.OUR_COMPANY_ADDRESS;

describe.each([true, false])(
  'company settings (database connected: %s)',
  (connected) => {
    let h: ReturnType<typeof createHarness>;
    let pngDataUrl: string;
    let jpegDataUrl: string;

    beforeAll(async () => {
      const source = {
        create: {
          width: 20,
          height: 10,
          channels: 3 as const,
          background: '#336699',
        },
      };
      pngDataUrl = `data:image/png;base64,${(await sharp(source).png().toBuffer()).toString('base64')}`;
      jpegDataUrl = `data:image/jpeg;base64,${(await sharp(source).jpeg().toBuffer()).toString('base64')}`;
    });

    beforeEach(async () => {
      delete process.env.NEXT_PUBLIC_COMPANY_LOGO_URL;
      delete process.env.OUR_COMPANY_ADDRESS;
      h = createHarness(connected);
      await h.service.updateCompanySettings({
        name: 'Original company',
        address: 'Original address',
        logoUrl: '/branding/original-logo.png',
        stampUrl: 'https://example.test/original-stamp.png',
        defaultLocale: 'en',
        defaultCurrency: 'USD',
      });
      jest.clearAllMocks();
    });

    afterEach(() => {
      for (const [key, value] of [
        ['NEXT_PUBLIC_COMPANY_LOGO_URL', logoEnv],
        ['OUR_COMPANY_ADDRESS', addressEnv],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    async function expectRejectedWithoutChanges(
      patch: SettingsPatch,
      code?: { field: ImageField },
    ) {
      const before = await h.service.getCompanySettings();
      const rowsBefore = Array.from(h.rows.entries());
      const tenantBefore = { ...h.tenant };
      jest.clearAllMocks();

      await expect(
        h.service.updateCompanySettings(patch),
      ).rejects.toMatchObject({
        status: 400,
        ...(code
          ? { response: { code: 'BRANDING_IMAGE_INVALID', field: code.field } }
          : {}),
      });

      expect(h.writes()).toBe(0);
      expect(Array.from(h.rows.entries())).toEqual(rowsBefore);
      expect(h.tenant).toEqual(tenantBefore);
      expect(await h.service.getCompanySettings()).toEqual(before);
    }

    describe('validation happens before anything is saved', () => {
      const otherChanges = {
        name: 'Changed company',
        address: 'Changed address',
        defaultLocale: 'he',
        defaultCurrency: 'ILS',
      };

      it.each<ImageField>(['logoUrl', 'stampUrl'])(
        'rejects an invalid %s together with otherwise valid changes',
        async (field) => {
          await expectRejectedWithoutChanges(
            {
              ...otherChanges,
              logoUrl: pngDataUrl,
              stampUrl: '/branding/new-stamp.png',
              [field]: 17,
            } as SettingsPatch,
            { field },
          );
        },
      );

      it('rejects a mislabeled second image without saving a valid first one', async () => {
        await expectRejectedWithoutChanges(
          {
            ...otherChanges,
            logoUrl: pngDataUrl,
            stampUrl: jpegDataUrl.replace('image/jpeg', 'image/png'),
          },
          { field: 'stampUrl' },
        );
      });

      it('rejects an invalid image without deleting the logo that the same request clears', async () => {
        await expectRejectedWithoutChanges(
          {
            ...otherChanges,
            logoUrl: null,
            stampUrl: 'data:image/png;base64,AAAA=',
          },
          { field: 'stampUrl' },
        );
      });

      it.each([
        ['an empty company name', { name: '   ' }],
        ['a malformed accent color', { accentColor: '#12345' }],
        ['an accent color without the hash', { accentColor: '123456' }],
        ['an unknown font', { font: 'comic-sans' }],
        ['an unknown document language', { defaultDocumentLanguage: 'fr' }],
        ['an unknown interface locale', { defaultLocale: 'fr' }],
        ['a lower-case currency code', { defaultCurrency: 'usd' }],
        ['a currency code of the wrong length', { defaultCurrency: 'USDX' }],
      ])(
        'rejects %s together with otherwise valid changes',
        async (_name, invalid) => {
          await expectRejectedWithoutChanges({ phone: '+972-123', ...invalid });
        },
      );

      it('accepts the documented values at the edge of each rule', async () => {
        const result = await h.service.updateCompanySettings({
          accentColor: '#aB09fF',
          font: 'open-sans',
          defaultDocumentLanguage: 'he',
          defaultLocale: 'ru',
          defaultCurrency: 'ILS',
        });
        expect(result).toMatchObject({
          accentColor: '#aB09fF',
          font: 'open-sans',
          defaultDocumentLanguage: 'he',
        });
      });
    });

    describe('saving', () => {
      it('trims text fields, stores images as given and applies tenant defaults only with a database', async () => {
        const before = await h.service.getCompanySettings();
        const result = await h.service.updateCompanySettings({
          name: '  Changed company  ',
          address: '  Changed address  ',
          logoUrl: pngDataUrl,
          stampUrl: SVG_DATA_URL,
          defaultLocale: 'he',
          defaultCurrency: 'ILS',
        });

        expect(result).toEqual({
          ...before,
          name: 'Changed company',
          address: 'Changed address',
          logoUrl: pngDataUrl,
          stampUrl: SVG_DATA_URL,
          defaultLocale: connected ? 'he' : 'en',
          defaultCurrency: connected ? 'ILS' : 'USD',
        });
        if (!connected) expect(h.prisma.tenant.update).not.toHaveBeenCalled();
      });

      it('leaves everything that is not in the request untouched', async () => {
        const before = await h.service.getCompanySettings();
        const rowsBefore = new Map(h.rows);

        expect(
          await h.service.updateCompanySettings({ name: '  New company  ' }),
        ).toEqual({
          ...before,
          name: 'New company',
        });

        for (const [key, value] of rowsBefore) {
          if (!key.endsWith('company.name'))
            expect(h.rows.get(key)).toBe(value);
        }
        expect(h.prisma.tenant.update).not.toHaveBeenCalled();
      });

      it('stores web addresses, local paths and SVG data URLs exactly as given', async () => {
        const logoUrl = 'https://example.test/logo.png?version=2#brand';
        const result = await h.service.updateCompanySettings({
          logoUrl,
          stampUrl: SVG_DATA_URL,
        });
        expect(result.logoUrl).toBe(logoUrl);
        expect(result.stampUrl).toBe(SVG_DATA_URL);
        expect(
          (
            await h.service.updateCompanySettings({
              stampUrl: '/branding/stamp.png',
            })
          ).stampUrl,
        ).toBe('/branding/stamp.png');
      });

      it('keeps old stored or environment branding readable during an unrelated update', async () => {
        const legacyLogo = 'javascript:legacy-logo';
        if (connected) {
          h.rows.set(`${TENANT_ID}:company.logoUrl`, legacyLogo);
          h.rows.set(
            `${TENANT_ID}:company.stampUrl`,
            'data:image/png;base64,legacy-invalid',
          );
        } else {
          process.env.NEXT_PUBLIC_COMPANY_LOGO_URL = legacyLogo;
          await h.service.updateCompanySettings({ logoUrl: null });
        }
        const before = await h.service.getCompanySettings();
        expect(before.logoUrl).toBe(legacyLogo);

        expect(
          await h.service.updateCompanySettings({ phone: '+972-123' }),
        ).toEqual({ ...before, phone: '+972-123' });
      });
    });

    describe('clearing', () => {
      it.each([null, ''])(
        'clears a text field when given %p and falls back to the environment value',
        async (cleared) => {
          process.env.OUR_COMPANY_ADDRESS = 'Environment address';
          const result = await h.service.updateCompanySettings({
            address: cleared,
          });
          expect(result.address).toBe('Environment address');
        },
      );

      it('shows the environment company name until a name is saved', async () => {
        process.env.NEXT_PUBLIC_COMPANY_NAME = 'Environment company';
        try {
          const fresh = createHarness(connected, 'fresh-tenant');
          expect((await fresh.service.getCompanySettings()).name).toBe(
            'Environment company',
          );
        } finally {
          delete process.env.NEXT_PUBLIC_COMPANY_NAME;
        }
      });

      it('treats null as removal with environment fallback for the logo, but an empty string as a stored empty value', async () => {
        process.env.NEXT_PUBLIC_COMPANY_LOGO_URL =
          'https://example.test/fallback.png';
        const removed = await h.service.updateCompanySettings({
          logoUrl: null,
          stampUrl: null,
        });
        expect(removed.logoUrl).toBe('https://example.test/fallback.png');
        expect(removed.stampUrl).toBeNull();

        const empty = await h.service.updateCompanySettings({
          logoUrl: '',
          stampUrl: '',
        });
        expect(empty.logoUrl).toBe('');
        expect(empty.stampUrl).toBe('');
      });
    });
  },
);

describe('company settings are kept per tenant', () => {
  it('shows each tenant only its own values and never changes another tenant row', async () => {
    const rows = new Map<string, string>();
    const a = createHarness(true, 'tenant-a', rows);
    const b = createHarness(true, 'tenant-b', rows);

    await a.service.updateCompanySettings({
      name: 'Alpha',
      logoUrl: '/alpha.png',
    });
    expect((await b.service.getCompanySettings()).name).toBe('Toplegen');
    expect((await b.service.getCompanySettings()).logoUrl).toBeNull();

    await b.service.updateCompanySettings({ name: 'Beta' });
    await b.service.updateCompanySettings({ logoUrl: null });
    expect(await a.service.getCompanySettings()).toMatchObject({
      name: 'Alpha',
      logoUrl: '/alpha.png',
    });
  });

  it('reports the country of the tenant record, which settings cannot change', async () => {
    const h = createHarness(true);
    const result = await h.service.updateCompanySettings({
      name: 'Whatever',
      country: 'FR',
    } as SettingsPatch);
    expect(result.country).toBe('DE');
  });
});
