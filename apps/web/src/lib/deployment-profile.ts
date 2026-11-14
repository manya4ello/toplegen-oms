export type WebDeploymentProfile = 'single_company' | 'legacy_saas';

type WebDeploymentEnvironment = Record<string, string | undefined>;

export function readWebDeploymentProfile(
  env: WebDeploymentEnvironment = process.env,
): WebDeploymentProfile {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const profile =
    env.DEPLOYMENT_PROFILE?.trim().toLowerCase() ||
    (nodeEnv === 'production' ? 'single_company' : 'legacy_saas');

  if (profile !== 'single_company' && profile !== 'legacy_saas') {
    throw new Error(
      'Invalid deployment profile: DEPLOYMENT_PROFILE must be single_company or legacy_saas',
    );
  }
  if (profile === 'legacy_saas' && nodeEnv === 'production') {
    throw new Error(
      'Invalid deployment profile: legacy_saas is not supported in production',
    );
  }
  return profile;
}

export function isSingleCompanyWebDeployment(
  env: WebDeploymentEnvironment = process.env,
): boolean {
  return readWebDeploymentProfile(env) === 'single_company';
}
