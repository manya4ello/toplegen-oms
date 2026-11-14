/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import nextConfig from '../../../../next.config';
import { AuthorizationCard } from './authorization-card';

let mockLocale = 'en';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));
jest.mock('@/components/company-logo', () => ({ CompanyLogo: () => null }));
jest.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }));
jest.mock('@/components/theme-toggle', () => ({ ThemeToggle: () => null }));

const request = { client_id: 'client-a', redirect_uri: 'https://evil.example/cb' };

// #35: registration is open and the client picks its own name, so the screen
// must show where the authorization code goes and that the name is unverified.
describe('OAuth consent screen', () => {
  beforeEach(() => { mockLocale = 'en'; });
  it('shows the redirect host and warns that the client name is self-chosen', () => {
    render(<AuthorizationCard request={request} clientName="Claude" redirectHost="evil.example" redirectLoopback={false} userName="Dana" />);

    expect(screen.getByText('evil.example')).toBeTruthy();
    expect(screen.getByText('Unverified')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('The name “Claude” was chosen by the app itself');
    expect(screen.queryByText(/an app on this computer/)).toBeNull();
  });

  it.each([['ru', 'Не проверено', 'Разрешить'], ['he', 'לא מאומת', 'אישור']])(
    'isolates receiver text and keeps the warning keyboard accessible in %s', (locale, badge, approve) => {
      mockLocale = locale;
      render(<AuthorizationCard request={request} clientName={'Synthetic' .repeat(50)} redirectHost="long.receiver.example:8443" redirectLoopback={false} userName="Dana" />);
      expect(screen.getByText(badge)).toBeTruthy();
      expect(screen.getByText('long.receiver.example:8443').tagName).toBe('BDI');
      expect(screen.getByText('long.receiver.example:8443').getAttribute('dir')).toBe('ltr');
      const warning = screen.getByRole('note');
      warning.focus(); expect(document.activeElement).toBe(warning);
      expect(screen.getByRole('button', { name: approve }).getAttribute('aria-describedby')).toContain(warning.id);
    },
  );
  it('does not let self-chosen bidi controls disguise the surrounding warning', () => {
    const { container } = render(<AuthorizationCard request={request} clientName={'Claude\u202Eexample'} redirectHost="real.example" redirectLoopback={false} userName="Dana" />);
    expect(container.textContent).not.toContain('\u202E');
    expect(screen.getByRole('note').textContent).toContain('Claudeexample');
  });

  it('marks a loopback redirect as an app on this computer', () => {
    render(<AuthorizationCard request={request} clientName="Claude Code" redirectHost="127.0.0.1:45123" redirectLoopback userName="Dana" />);

    expect(screen.getByText('127.0.0.1:45123')).toBeTruthy();
    expect(screen.getByText(/an app on this computer/)).toBeTruthy();
  });

  it('forbids framing the consent page', async () => {
    const rules = await nextConfig.headers!();
    const consent = rules.find((rule) => rule.source === '/oauth/:path*');

    expect(consent?.headers).toEqual(expect.arrayContaining([
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
      { key: 'X-Frame-Options', value: 'DENY' },
    ]));
  });
});
