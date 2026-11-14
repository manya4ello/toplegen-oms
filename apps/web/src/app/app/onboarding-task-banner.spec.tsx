import { renderToStaticMarkup } from 'react-dom/server';
import { OnboardingTaskBanner } from './onboarding-task-banner';

const mockUsePathname = jest.fn(() => '/app/settings/users');

jest.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
}));

describe('OnboardingTaskBanner', () => {
  beforeEach(() => {
    mockUsePathname.mockReturnValue('/app/settings/users');
  });

  it('makes unfinished setup and the exact return step explicit', () => {
    const html = renderToStaticMarkup(
      <OnboardingTaskBanner
        task={{
          id: 'users',
          step: 2,
          label: 'Users',
          description: 'Invite team members, then return to setup.',
          returnHref: '/app/setup?step=users',
        }}
      />,
    );

    expect(html).toContain('Setup in progress · Step 2 of 4: Users');
    expect(html).toContain('href="/app/setup?step=users"');
    expect(html).toContain('Return to setup');
  });

  it('does not keep a stale settings task visible after returning to setup', () => {
    mockUsePathname.mockReturnValue('/app/setup');

    const html = renderToStaticMarkup(
      <OnboardingTaskBanner
        task={{
          id: 'users',
          step: 2,
          label: 'Users',
          description: 'Invite team members, then return to setup.',
          returnHref: '/app/setup?step=users',
        }}
      />,
    );

    expect(html).toBe('');
  });
});
