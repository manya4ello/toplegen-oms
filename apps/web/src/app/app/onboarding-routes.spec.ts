import {
  ONBOARDING_INTEGRATIONS_PATH,
  ONBOARDING_SETUP_PATH,
  ONBOARDING_USERS_PATH,
  canAccessDuringOnboarding,
  getOnboardingTask,
  parseSetupStep,
  setupHrefForStep,
} from './onboarding-routes';

describe('canAccessDuringOnboarding', () => {
  it.each([
    ONBOARDING_SETUP_PATH,
    `${ONBOARDING_SETUP_PATH}/`,
    ONBOARDING_USERS_PATH,
    `${ONBOARDING_USERS_PATH}/invite`,
    ONBOARDING_INTEGRATIONS_PATH,
    `${ONBOARDING_INTEGRATIONS_PATH}/provider`,
  ])('allows the setup workflow route %s', (pathname) => {
    expect(canAccessDuringOnboarding(pathname)).toBe(true);
  });

  it.each([
    '/app',
    '/app/settings/company',
    '/app/settings/users-archive',
    '/app/settings/integrations-old',
  ])('keeps unrelated application route %s behind onboarding', (pathname) => {
    expect(canAccessDuringOnboarding(pathname)).toBe(false);
  });
});

describe('onboarding task continuity', () => {
  it('returns the users task to step 2 of setup', () => {
    expect(getOnboardingTask(ONBOARDING_USERS_PATH)).toMatchObject({
      id: 'users',
      step: 2,
      returnHref: '/app/setup?step=users',
    });
  });

  it.each([
    ONBOARDING_INTEGRATIONS_PATH,
    '/app/settings/email',
    '/app/settings/email/gmail',
    '/app/settings/messenger',
    '/app/settings/qb-export',
    '/app/settings/icount',
  ])('keeps integration configuration route %s inside step 3', (pathname) => {
    expect(getOnboardingTask(pathname)).toMatchObject({
      id: 'integrations',
      step: 3,
      returnHref: '/app/setup?step=integrations',
    });
    expect(canAccessDuringOnboarding(pathname)).toBe(true);
  });

  it('does not classify an unrelated settings page as setup work', () => {
    expect(getOnboardingTask('/app/settings/company')).toBeNull();
  });

  it.each([
    ['company', 1],
    ['users', 2],
    ['integrations', 3],
    ['finish', 4],
    [undefined, 1],
    ['unknown', 1],
  ] as const)('parses setup step %s as %s', (value, expected) => {
    expect(parseSetupStep(value)).toBe(expected);
  });

  it.each([
    [1, '/app/setup?step=company'],
    [2, '/app/setup?step=users'],
    [3, '/app/setup?step=integrations'],
    [4, '/app/setup?step=finish'],
  ] as const)('builds a stable setup URL for step %s', (step, expected) => {
    expect(setupHrefForStep(step)).toBe(expected);
  });
});
