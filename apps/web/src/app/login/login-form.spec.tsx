import { renderToStaticMarkup } from 'react-dom/server';
import { LoginForm } from './login-form';

jest.mock('@/components/providers', () => ({
  useLocale: () => ({
    t: {
      login: {
        loginField: 'Login',
        passwordField: 'Password',
        showPassword: 'Show password',
        hidePassword: 'Hide password',
        forgotPassword: 'Forgot password?',
        submit: 'Open workspace',
        noAccount: 'No account?',
        register: 'Register',
      },
    },
  }),
}));

describe('LoginForm', () => {
  it('keeps credentials labelled and makes password visibility keyboard-accessible', () => {
    const html = renderToStaticMarkup(
      <LoginForm registrationAvailable={false} />,
    );

    expect(html).toContain('id="login-username"');
    expect(html).toContain('name="login"');
    expect(html).toContain('autoComplete="username"');
    expect(html).toContain('id="login-password"');
    expect(html).toContain('name="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('aria-controls="login-password"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('tabindex="-1"');
    expect(html).toContain('min-h-12');
  });

  it('marks both credentials required so the browser blocks an empty submission', () => {
    const html = renderToStaticMarkup(
      <LoginForm registrationAvailable={false} />,
    );

    const inputs = html.match(/<input[^>]*>/g) ?? [];
    for (const name of ['login', 'password']) {
      const input = inputs.find((tag) => tag.includes(`name="${name}"`));
      expect(input).toBeDefined();
      expect(input).toContain('required=""');
    }
  });

  it('only shows registration when the deployment enables it', () => {
    const disabled = renderToStaticMarkup(
      <LoginForm registrationAvailable={false} />,
    );
    const enabled = renderToStaticMarkup(
      <LoginForm registrationAvailable />,
    );

    expect(disabled).not.toContain('href="/register"');
    expect(enabled).toContain('href="/register"');
  });
});
