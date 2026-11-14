import {
  DeploymentProfileConfigurationError,
  readDeploymentProfile,
} from './deployment-profile';

describe('readDeploymentProfile', () => {
  it('uses single_company as the production default', () => {
    const profile = readDeploymentProfile({
      NODE_ENV: 'production',
      SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
      SINGLE_COMPANY_TENANT_SLUG: 'acme-industrial',
    });

    expect(profile).toEqual({
      kind: 'single_company',
      tenant: {
        id: undefined,
        name: 'Acme Industrial',
        slug: 'acme-industrial',
        country: 'IL',
        defaultLocale: 'en',
        defaultCurrency: 'USD',
      },
    });
  });

  it('keeps legacy SaaS available only as an explicit non-production compatibility mode', () => {
    expect(
      readDeploymentProfile({
        NODE_ENV: 'test',
        DEPLOYMENT_PROFILE: 'legacy_saas',
      }),
    ).toEqual({ kind: 'legacy_saas' });

    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'legacy_saas',
      }),
    ).toThrow('legacy_saas is not supported in production');
  });

  it('fails with actionable errors when the single-company identity is incomplete', () => {
    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'single_company',
      }),
    ).toThrow(DeploymentProfileConfigurationError);

    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'single_company',
        SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
      }),
    ).toThrow('SINGLE_COMPANY_TENANT_SLUG');
  });

  it('rejects unknown profiles and malformed tenant selectors', () => {
    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'test',
        DEPLOYMENT_PROFILE: 'saas',
      }),
    ).toThrow('DEPLOYMENT_PROFILE');

    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'single_company',
        SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
        SINGLE_COMPANY_TENANT_SLUG: 'Acme Industrial',
      }),
    ).toThrow('SINGLE_COMPANY_TENANT_SLUG');

    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'single_company',
        SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
        SINGLE_COMPANY_TENANT_SLUG: 'acme-industrial',
        SINGLE_COMPANY_TENANT_ID: 'not-a-uuid',
      }),
    ).toThrow('SINGLE_COMPANY_TENANT_ID');
  });

  it('rejects reserved slugs and accepts legacy UUID selectors', () => {
    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
        SINGLE_COMPANY_TENANT_SLUG: 'internal',
      }),
    ).toThrow('reserved');

    expect(
      readDeploymentProfile({
        NODE_ENV: 'production',
        SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
        SINGLE_COMPANY_TENANT_SLUG: 'acme-industrial',
        SINGLE_COMPANY_TENANT_ID: '00000000-0000-0000-0000-000000000001',
      }),
    ).toMatchObject({
      tenant: { id: '00000000-0000-0000-0000-000000000001' },
    });
  });

  it('rejects copy-paste placeholder company identities before startup writes', () => {
    expect(() =>
      readDeploymentProfile({
        NODE_ENV: 'production',
        SINGLE_COMPANY_TENANT_NAME: 'CHANGE_ME Company Name',
        SINGLE_COMPANY_TENANT_SLUG: 'change-me-company',
      }),
    ).toThrow('placeholder');
  });
});
