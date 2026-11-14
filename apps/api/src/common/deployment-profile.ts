import { tenantSlugValidationError } from './tenant-slug';

export type DeploymentProfile =
  | { kind: 'legacy_saas' }
  | {
      kind: 'single_company';
      tenant: {
        id?: string;
        name: string;
        slug: string;
        country: string;
        defaultLocale: string;
        defaultCurrency: string;
      };
    };

export type DeploymentEnvironment = Record<string, string | undefined>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class DeploymentProfileConfigurationError extends Error {
  constructor(message: string) {
    super(`Invalid deployment profile: ${message}`);
    this.name = 'DeploymentProfileConfigurationError';
  }
}

function required(env: DeploymentEnvironment, key: string): string {
  const value = env[key]?.trim();
  if (!value) {
    throw new DeploymentProfileConfigurationError(`${key} is required`);
  }
  return value;
}

/**
 * Parse the runtime boundary before any database or HTTP work begins.
 *
 * Production defaults to one company per runtime. The old SaaS profile remains
 * available only for tests and local compatibility while the migration is in
 * progress; it can never be selected in production.
 */
export function readDeploymentProfile(
  env: DeploymentEnvironment = process.env,
): DeploymentProfile {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const rawProfile = env.DEPLOYMENT_PROFILE?.trim().toLowerCase();
  const kind = rawProfile || (nodeEnv === 'production' ? 'single_company' : 'legacy_saas');

  if (kind !== 'single_company' && kind !== 'legacy_saas') {
    throw new DeploymentProfileConfigurationError(
      'DEPLOYMENT_PROFILE must be single_company or legacy_saas',
    );
  }

  if (kind === 'legacy_saas') {
    if (nodeEnv === 'production') {
      throw new DeploymentProfileConfigurationError(
        'legacy_saas is not supported in production',
      );
    }
    return { kind };
  }

  const name = required(env, 'SINGLE_COMPANY_TENANT_NAME');
  const slug = required(env, 'SINGLE_COMPANY_TENANT_SLUG');
  if (/change[_ -]?me/i.test(name) || /^change-me(?:-|$)/i.test(slug)) {
    throw new DeploymentProfileConfigurationError(
      'SINGLE_COMPANY_TENANT_NAME and SINGLE_COMPANY_TENANT_SLUG must not contain example placeholder values',
    );
  }
  const slugError = tenantSlugValidationError(slug);
  if (slugError) {
    throw new DeploymentProfileConfigurationError(
      `SINGLE_COMPANY_TENANT_SLUG is invalid: ${slugError}`,
    );
  }

  const id = env.SINGLE_COMPANY_TENANT_ID?.trim() || undefined;
  if (id && !UUID_PATTERN.test(id)) {
    throw new DeploymentProfileConfigurationError(
      'SINGLE_COMPANY_TENANT_ID must be a valid UUID',
    );
  }

  return {
    kind,
    tenant: {
      id,
      name,
      slug,
      country: env.SINGLE_COMPANY_TENANT_COUNTRY?.trim() || 'IL',
      defaultLocale: env.SINGLE_COMPANY_TENANT_LOCALE?.trim() || 'en',
      defaultCurrency: env.SINGLE_COMPANY_TENANT_CURRENCY?.trim() || 'USD',
    },
  };
}

export function isSingleCompanyDeployment(
  env: DeploymentEnvironment = process.env,
): boolean {
  return readDeploymentProfile(env).kind === 'single_company';
}
