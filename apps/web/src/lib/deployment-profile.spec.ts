import { readWebDeploymentProfile } from './deployment-profile';

describe('readWebDeploymentProfile', () => {
  it('uses single_company as the production default', () => {
    expect(readWebDeploymentProfile({ NODE_ENV: 'production' })).toBe(
      'single_company',
    );
  });

  it('keeps legacy SaaS only for non-production compatibility', () => {
    expect(
      readWebDeploymentProfile({
        NODE_ENV: 'test',
        DEPLOYMENT_PROFILE: 'legacy_saas',
      }),
    ).toBe('legacy_saas');

    expect(() =>
      readWebDeploymentProfile({
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'legacy_saas',
      }),
    ).toThrow('legacy_saas is not supported in production');
  });

  it('rejects unknown values', () => {
    expect(() =>
      readWebDeploymentProfile({
        NODE_ENV: 'test',
        DEPLOYMENT_PROFILE: 'saas',
      }),
    ).toThrow('DEPLOYMENT_PROFILE');
  });
});
