'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  ONBOARDING_USERS_PATH,
  setupHrefForStep,
  type OnboardingStep,
} from '../onboarding-routes';
import { EmailSettingsView } from '../settings/email/email-settings-view';
import type { EmailConnectorView } from '../settings/email/email-settings.types';
import { useLocale } from '@/components/providers';

interface TenantRecord {
  id: string;
  name: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  activeCurrencies: string[];
  plan: string;
  onboardingCompleted: boolean;
  createdAt: string;
}

interface WizardProps {
  tenant: TenantRecord;
  initialStep?: OnboardingStep;
}

const STEP_COPY = {
  ru: {
    labels: ['Компания', 'Сотрудники', 'Интеграции', 'Готово'],
    progress: 'Ход настройки', companyTitle: 'Настройка компании', companyHint: 'Проверьте и подтвердите данные компании.',
    companyName: 'Название компании', country: 'Страна', currencies: 'Активные валюты', saving: 'Сохраняем…', saveFailed: 'Не удалось сохранить',
    inviteTitle: 'Пригласите команду', inviteHint: 'Добавьте сотрудников на странице настроек пользователей.',
    manageUsers: 'Пользователями, ролями и правами можно управлять в', usersSettings: 'Настройки → Пользователи', openUsers: 'Открыть настройки пользователей',
    connectTitle: 'Подключите почту организации', connectHint: 'Google и Microsoft используют безопасную авторизацию. Почту можно пропустить и завершить настройку.',
    continue: 'Продолжить', skip: 'Пока пропустить', ready: 'Почта организации готова.',
    notReady: 'Почта не готова. Зависящие от неё операции останутся заблокированными до подключения.',
    finishTitle: 'Всё готово!', finishHint: 'Рабочее пространство готово к началу работы.',
    companySaved: '✓ Данные компании сохранены', usersReady: '✓ Сотрудников можно пригласить в настройках',
    finishReady: '✓ Почта организации готова', finishNotReady: '○ Почта не готова',
    finishError: '○ Не удалось подтвердить готовность почты', checking: '… Проверяем почту организации',
    warning: 'Почта не готова. Зависящие от неё операции останутся заблокированными до подключения в настройках.',
    readinessUnknown: 'Готовность почты не подтверждена. Можно завершить настройку и проверить почту позже.', readinessChecking: 'Проверяем почту организации…',
    opening: 'Открываем рабочее пространство…', dashboard: 'Перейти к работе',
  },
  en: {
    labels: ['Company', 'Users', 'Integrations', 'Finish'],
    progress: 'Setup progress', companyTitle: 'Company setup', companyHint: 'Review and confirm your company details.',
    companyName: 'Company name', country: 'Country', currencies: 'Active currencies', saving: 'Saving…', saveFailed: 'Save failed',
    inviteTitle: 'Invite your team', inviteHint: 'Add team members from the Users settings page.',
    manageUsers: 'You can manage users, roles, and permissions in', usersSettings: 'Settings → Users', openUsers: 'Open Users settings',
    connectTitle: 'Connect organization email', connectHint: 'Google and Microsoft use secure authorization. You can skip email and finish setup now.',
    continue: 'Continue', skip: 'Skip for now', ready: 'Organization email is ready.',
    notReady: 'Email is not ready. Email-dependent work will stay blocked until it is connected.',
    finishTitle: "You're all set!", finishHint: 'Your workspace is ready. Start managing your operations.',
    companySaved: '✓ Company details saved', usersReady: '✓ Users can be invited from Settings',
    finishReady: '✓ Organization email is ready', finishNotReady: '○ Email is not ready',
    finishError: '○ Email readiness could not be confirmed', checking: '… Checking organization email',
    warning: 'Email is not ready. Email-dependent work will stay blocked until it is connected from Settings.',
    readinessUnknown: 'Email readiness could not be confirmed. You can finish setup and check Email settings afterward.', readinessChecking: 'Checking organization email status…',
    opening: 'Opening workspace…', dashboard: 'Go to dashboard',
  },
  he: {
    labels: ['חברה', 'משתמשים', 'אינטגרציות', 'סיום'],
    progress: 'התקדמות ההגדרה', companyTitle: 'הגדרת החברה', companyHint: 'יש לבדוק ולאשר את פרטי החברה.',
    companyName: 'שם החברה', country: 'מדינה', currencies: 'מטבעות פעילים', saving: 'שומר…', saveFailed: 'השמירה נכשלה',
    inviteTitle: 'הזמנת הצוות', inviteHint: 'ניתן להוסיף אנשי צוות בדף הגדרות המשתמשים.',
    manageUsers: 'ניתן לנהל משתמשים, תפקידים והרשאות דרך', usersSettings: 'הגדרות ← משתמשים', openUsers: 'פתיחת הגדרות משתמשים',
    connectTitle: 'חיבור אימייל ארגוני', connectHint: 'Google ו-Microsoft משתמשות באישור מאובטח. אפשר לדלג על האימייל ולסיים כעת.',
    continue: 'המשך', skip: 'דלג לעת עתה', ready: 'האימייל הארגוני מוכן.',
    notReady: 'האימייל אינו מוכן. פעולות התלויות בו יישארו חסומות עד לחיבור.',
    finishTitle: 'הכול מוכן!', finishHint: 'סביבת העבודה מוכנה לתחילת הפעילות.',
    companySaved: '✓ פרטי החברה נשמרו', usersReady: '✓ ניתן להזמין משתמשים מההגדרות',
    finishReady: '✓ האימייל הארגוני מוכן', finishNotReady: '○ האימייל אינו מוכן',
    finishError: '○ לא ניתן לאמת את מצב האימייל', checking: '… בודק את האימייל הארגוני',
    warning: 'האימייל אינו מוכן. פעולות התלויות בו יישארו חסומות עד לחיבור מההגדרות.',
    readinessUnknown: 'לא ניתן לאמת את מוכנות האימייל. אפשר לסיים ולבדוק אותו מאוחר יותר בהגדרות.', readinessChecking: 'בודק את מצב האימייל הארגוני…',
    opening: 'פותח את סביבת העבודה…', dashboard: 'מעבר לסביבת העבודה',
  },
} as const;

const CURRENCIES = ['USD', 'EUR', 'ILS', 'GBP', 'CNY', 'JPY'] as const;

export function isOrganizationEmailReady(
  connector: Pick<
    EmailConnectorView,
    'ownership' | 'lifecycle' | 'readHealth' | 'sendHealth'
  >,
): boolean {
  const usableHealth = (health: EmailConnectorView['readHealth']) =>
    health === 'HEALTHY' || health === 'DEGRADED';
  return (
    connector.ownership === 'ORGANIZATION' &&
    (connector.lifecycle === 'ACTIVE' || connector.lifecycle === 'DEGRADED') &&
    usableHealth(connector.readHealth) &&
    usableHealth(connector.sendHealth)
  );
}

export function OnboardingWizard({ tenant, initialStep = 1 }: WizardProps) {
  const router = useRouter();
  const { locale } = useLocale();
  const stepCopy = STEP_COPY[locale];
  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailReady, setEmailReady] = useState<boolean | null>(
    initialStep === 4 ? null : false,
  );
  const [emailReadinessError, setEmailReadinessError] = useState(false);
  const stepContentRef = useRef<HTMLDivElement>(null);

  // Step 1 form state — prefilled from tenant
  const [companyName, setCompanyName] = useState(tenant.name);
  const [country, setCountry] = useState(tenant.country);
  const [currencies, setCurrencies] = useState<string[]>(tenant.activeCurrencies);

  useEffect(() => {
    if (step !== 4) return;
    const controller = new AbortController();
    setEmailReady(null);
    setEmailReadinessError(false);
    void fetch('/api/proxy/email/connectors', {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Email readiness check failed');
        return response.json() as Promise<EmailConnectorView[]>;
      })
      .then((connectors) => {
        setEmailReady(connectors.some(isOrganizationEmailReady));
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setEmailReadinessError(true);
      });
    return () => controller.abort();
  }, [step]);

  function goToStep(nextStep: OnboardingStep) {
    setStep(nextStep);
    router.replace(setupHrefForStep(nextStep), { scroll: false });
    window.requestAnimationFrame(() => stepContentRef.current?.focus());
  }

  async function patchTenant(data: Partial<TenantRecord>) {
    const res = await fetch('/api/tenants/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message ?? stepCopy.saveFailed);
    }
    return (await res.json()) as { tenant: TenantRecord };
  }

  async function handleStep1() {
    setSaving(true);
    setError(null);
    try {
      await patchTenant({ name: companyName, country, activeCurrencies: currencies });
      goToStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : stepCopy.saveFailed);
    } finally {
      setSaving(false);
    }
  }

  async function handleFinish() {
    setSaving(true);
    setError(null);
    try {
      await patchTenant({ onboardingCompleted: true });
      router.push('/app');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : stepCopy.saveFailed);
      setSaving(false);
    }
  }

  function toggleCurrency(code: string) {
    setCurrencies((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl space-y-8">
      {/* Step indicator */}
      <nav className="grid grid-cols-4 gap-1 sm:flex sm:items-center sm:gap-2" aria-label={stepCopy.progress}>
        {stepCopy.labels.map((label, idx) => {
          const stepId = (idx + 1) as OnboardingStep;
          return (
          <div key={stepId} className="flex min-w-0 flex-col items-center gap-1 sm:flex-row sm:gap-2">
            <div
              aria-current={step === stepId ? 'step' : undefined}
              className={[
                'flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold',
                step === stepId
                  ? 'bg-blue-600 text-white'
                  : step > stepId
                    ? 'bg-green-600 text-white'
                    : 'border login-subheading',
              ].join(' ')}
            >
              {step > stepId ? '✓' : stepId}
            </div>
            <span
              className={[
                'text-sm',
                step === stepId ? 'login-heading font-semibold' : 'login-subheading',
              ].join(' ')}
            >
              {label}
            </span>
            {idx < stepCopy.labels.length - 1 && (
              <div className="mx-2 hidden h-px w-8 bg-current opacity-20 sm:block" />
            )}
          </div>
          );
        })}
      </nav>

      {/* Step content */}
      <div
        ref={stepContentRef}
        tabIndex={-1}
        role="region"
        aria-label={stepCopy.labels[step - 1]}
        className="login-card rounded-lg border p-8 space-y-6 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >

        {/* Step 1: Company data */}
        {step === 1 && (
          <>
            <div>
              <h2 className="login-heading text-2xl font-semibold">{stepCopy.companyTitle}</h2>
              <p className="login-subheading mt-1 text-sm">
                {stepCopy.companyHint}
              </p>
            </div>

            <label className="login-label grid gap-2 text-sm font-medium">
              {stepCopy.companyName}
              <input
                required
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="login-input rounded-lg border px-4 py-2.5 text-sm"
              />
            </label>

            <label className="login-label grid gap-2 text-sm font-medium">
              {stepCopy.country}
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="login-input rounded-lg border px-4 py-2.5 text-sm"
              >
                <option value="IL">Israel</option>
                <option value="US">United States</option>
                <option value="DE">Germany</option>
                <option value="GB">United Kingdom</option>
                <option value="OTHER">Other</option>
              </select>
            </label>

            <div className="grid gap-2">
              <span className="login-label text-sm font-medium">{stepCopy.currencies}</span>
              <div className="flex flex-wrap gap-2">
                {CURRENCIES.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => toggleCurrency(code)}
                    className={[
                      'rounded-full border px-3 py-1 text-xs font-medium transition',
                      currencies.includes(code)
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'login-subheading hover:login-heading',
                    ].join(' ')}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>

            {error && <p className="login-error text-sm">{error}</p>}

            <button
              type="button"
              disabled={saving || !companyName.trim()}
              onClick={handleStep1}
              className="login-btn-primary w-full rounded-lg px-4 py-2.5 text-sm font-medium"
            >
              {saving ? stepCopy.saving : stepCopy.continue}
            </button>
          </>
        )}

        {/* Step 2: Invite users */}
        {step === 2 && (
          <>
            <div>
              <h2 className="login-heading text-2xl font-semibold">{stepCopy.inviteTitle}</h2>
              <p className="login-subheading mt-1 text-sm">
                {stepCopy.inviteHint}
              </p>
            </div>

            <p className="login-subheading text-sm leading-relaxed">
              {stepCopy.manageUsers}{' '}
              <a
                href={ONBOARDING_USERS_PATH}
                className="underline login-heading"
              >
                {stepCopy.usersSettings}
              </a>
              .
            </p>

            <div className="flex gap-3">
              <a
                href={ONBOARDING_USERS_PATH}
                className="login-btn-primary flex-1 rounded-lg px-4 py-2.5 text-center text-sm font-medium"
              >
                {stepCopy.openUsers}
              </a>
              <button
                type="button"
                onClick={() => goToStep(3)}
                className="flex-1 rounded-lg border px-4 py-2.5 text-sm font-medium login-subheading hover:login-heading transition"
              >
                {stepCopy.continue}
              </button>
            </div>
          </>
        )}

        {/* Step 3: Integrations */}
        {step === 3 && (
          <>
            <div>
              <h2 className="login-heading text-2xl font-semibold">{stepCopy.connectTitle}</h2>
              <p className="login-subheading mt-1 text-sm">
                {stepCopy.connectHint}
              </p>
            </div>
            <EmailSettingsView
              scope="organization"
              returnContext="organization-setup"
              embedded
              onReadyChange={setEmailReady}
            />
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => goToStep(4)}
                className="login-btn-primary min-h-11 flex-1 rounded-lg px-4 py-2.5 text-sm font-medium"
              >
                {emailReady === true ? stepCopy.continue : stepCopy.skip}
              </button>
              <p className="login-subheading flex-1 self-center text-xs">
                {emailReady === true
                  ? stepCopy.ready
                  : stepCopy.notReady}
              </p>
            </div>
          </>
        )}

        {/* Step 4: Finish */}
        {step === 4 && (
          <>
            <div>
              <h2 className="login-heading text-2xl font-semibold">{stepCopy.finishTitle}</h2>
              <p className="login-subheading mt-1 text-sm">
                {stepCopy.finishHint}
              </p>
            </div>

            <ul className="space-y-2 text-sm login-subheading">
              <li>{stepCopy.companySaved}</li>
              <li>{stepCopy.usersReady}</li>
              <li>
                {emailReady === true
                  ? stepCopy.finishReady
                  : emailReady === false
                    ? stepCopy.finishNotReady
                    : emailReadinessError
                      ? stepCopy.finishError
                      : stepCopy.checking}
              </li>
            </ul>

            {emailReady === false ? (
              <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
                {stepCopy.warning}
              </p>
            ) : null}

            {emailReady === null ? (
              <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
                {emailReadinessError
                  ? stepCopy.readinessUnknown
                  : stepCopy.readinessChecking}
              </p>
            ) : null}

            {error && <p className="login-error text-sm">{error}</p>}

            <button
              type="button"
              disabled={saving}
              onClick={handleFinish}
              className="login-btn-primary w-full rounded-lg px-4 py-2.5 text-sm font-medium"
            >
              {saving ? stepCopy.opening : stepCopy.dashboard}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
