export const ONBOARDING_SETUP_PATH = '/app/setup';
export const ONBOARDING_USERS_PATH = '/app/settings/users';
export const ONBOARDING_INTEGRATIONS_PATH = '/app/settings/integrations';

export type OnboardingStep = 1 | 2 | 3 | 4;
export type OnboardingTaskId = 'users' | 'integrations';

export interface OnboardingTask {
  id: OnboardingTaskId;
  step: 2 | 3;
  label: string;
  description: string;
  returnHref: string;
}

const STEP_QUERY: Record<OnboardingStep, string> = {
  1: 'company',
  2: 'users',
  3: 'integrations',
  4: 'finish',
};

const ONBOARDING_TASKS: ReadonlyArray<
  OnboardingTask & { allowedPaths: readonly string[] }
> = [
  {
    id: 'users',
    step: 2,
    label: 'Users',
    description: 'Invite team members and assign their roles, then return to setup.',
    returnHref: `${ONBOARDING_SETUP_PATH}?step=users`,
    allowedPaths: [ONBOARDING_USERS_PATH],
  },
  {
    id: 'integrations',
    step: 3,
    label: 'Integrations',
    description: 'Configure the services you need, then return to setup.',
    returnHref: `${ONBOARDING_SETUP_PATH}?step=integrations`,
    allowedPaths: [
      ONBOARDING_INTEGRATIONS_PATH,
      '/app/settings/email',
      '/app/settings/messenger',
      '/app/settings/qb-export',
      '/app/settings/icount',
    ],
  },
];

function matchesPath(pathname: string, allowedPath: string): boolean {
  return pathname === allowedPath || pathname.startsWith(`${allowedPath}/`);
}

export function setupHrefForStep(step: OnboardingStep): string {
  return `${ONBOARDING_SETUP_PATH}?step=${STEP_QUERY[step]}`;
}

export function parseSetupStep(value: string | string[] | undefined): OnboardingStep {
  const raw = Array.isArray(value) ? value[0] : value;
  const match = Object.entries(STEP_QUERY).find(([, query]) => query === raw);
  return match ? (Number(match[0]) as OnboardingStep) : 1;
}

export function getOnboardingTask(pathname: string): OnboardingTask | null {
  const task = ONBOARDING_TASKS.find(({ allowedPaths }) =>
    allowedPaths.some((allowedPath) => matchesPath(pathname, allowedPath)),
  );

  if (!task) return null;

  return {
    id: task.id,
    step: task.step,
    label: task.label,
    description: task.description,
    returnHref: task.returnHref,
  };
}

export function canAccessDuringOnboarding(pathname: string): boolean {
  return matchesPath(pathname, ONBOARDING_SETUP_PATH) || getOnboardingTask(pathname) !== null;
}
