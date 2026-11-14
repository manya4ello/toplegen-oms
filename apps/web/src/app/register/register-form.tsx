'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { TurnstileWidget, useTurnstileConfig } from '@/components/turnstile-widget';
import {
  getNewPasswordPolicyError,
  getNewPasswordPolicyMessage,
} from '@/lib/password-policy';

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

const COUNTRIES = [
  { code: 'IL', name: 'Israel' },
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'IT', name: 'Italy' },
  { code: 'ES', name: 'Spain' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'BE', name: 'Belgium' },
  { code: 'AT', name: 'Austria' },
  { code: 'CH', name: 'Switzerland' },
  { code: 'PL', name: 'Poland' },
  { code: 'CZ', name: 'Czech Republic' },
  { code: 'RO', name: 'Romania' },
  { code: 'BG', name: 'Bulgaria' },
  { code: 'HU', name: 'Hungary' },
  { code: 'SE', name: 'Sweden' },
  { code: 'NO', name: 'Norway' },
  { code: 'DK', name: 'Denmark' },
  { code: 'FI', name: 'Finland' },
  { code: 'PT', name: 'Portugal' },
  { code: 'GR', name: 'Greece' },
  { code: 'IE', name: 'Ireland' },
  { code: 'RU', name: 'Russia' },
  { code: 'UA', name: 'Ukraine' },
  { code: 'BY', name: 'Belarus' },
  { code: 'KZ', name: 'Kazakhstan' },
  { code: 'UZ', name: 'Uzbekistan' },
  { code: 'GE', name: 'Georgia' },
  { code: 'AM', name: 'Armenia' },
  { code: 'AZ', name: 'Azerbaijan' },
  { code: 'TR', name: 'Turkey' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'JO', name: 'Jordan' },
  { code: 'EG', name: 'Egypt' },
  { code: 'MA', name: 'Morocco' },
  { code: 'NG', name: 'Nigeria' },
  { code: 'ZA', name: 'South Africa' },
  { code: 'KE', name: 'Kenya' },
  { code: 'CN', name: 'China' },
  { code: 'JP', name: 'Japan' },
  { code: 'KR', name: 'South Korea' },
  { code: 'IN', name: 'India' },
  { code: 'TH', name: 'Thailand' },
  { code: 'VN', name: 'Vietnam' },
  { code: 'MY', name: 'Malaysia' },
  { code: 'SG', name: 'Singapore' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'PH', name: 'Philippines' },
  { code: 'AU', name: 'Australia' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'CA', name: 'Canada' },
  { code: 'MX', name: 'Mexico' },
  { code: 'BR', name: 'Brazil' },
  { code: 'AR', name: 'Argentina' },
  { code: 'CL', name: 'Chile' },
  { code: 'CO', name: 'Colombia' },
  { code: 'PE', name: 'Peru' },
];

const CURRENCIES = [
  { code: 'USD', name: 'US Dollar' },
  { code: 'EUR', name: 'Euro' },
  { code: 'ILS', name: 'Israeli Shekel' },
  { code: 'GBP', name: 'British Pound' },
  { code: 'CHF', name: 'Swiss Franc' },
  { code: 'RUB', name: 'Russian Ruble' },
  { code: 'UAH', name: 'Ukrainian Hryvnia' },
  { code: 'KZT', name: 'Kazakh Tenge' },
  { code: 'GEL', name: 'Georgian Lari' },
  { code: 'TRY', name: 'Turkish Lira' },
  { code: 'AED', name: 'UAE Dirham' },
  { code: 'SAR', name: 'Saudi Riyal' },
  { code: 'EGP', name: 'Egyptian Pound' },
  { code: 'ZAR', name: 'South African Rand' },
  { code: 'NGN', name: 'Nigerian Naira' },
  { code: 'CNY', name: 'Chinese Yuan' },
  { code: 'JPY', name: 'Japanese Yen' },
  { code: 'KRW', name: 'South Korean Won' },
  { code: 'INR', name: 'Indian Rupee' },
  { code: 'THB', name: 'Thai Baht' },
  { code: 'VND', name: 'Vietnamese Dong' },
  { code: 'MYR', name: 'Malaysian Ringgit' },
  { code: 'SGD', name: 'Singapore Dollar' },
  { code: 'IDR', name: 'Indonesian Rupiah' },
  { code: 'PHP', name: 'Philippine Peso' },
  { code: 'AUD', name: 'Australian Dollar' },
  { code: 'NZD', name: 'New Zealand Dollar' },
  { code: 'CAD', name: 'Canadian Dollar' },
  { code: 'MXN', name: 'Mexican Peso' },
  { code: 'BRL', name: 'Brazilian Real' },
  { code: 'ARS', name: 'Argentine Peso' },
  { code: 'CLP', name: 'Chilean Peso' },
  { code: 'COP', name: 'Colombian Peso' },
  { code: 'PEN', name: 'Peruvian Sol' },
  { code: 'PLN', name: 'Polish Zloty' },
  { code: 'CZK', name: 'Czech Koruna' },
  { code: 'RON', name: 'Romanian Leu' },
  { code: 'BGN', name: 'Bulgarian Lev' },
  { code: 'HUF', name: 'Hungarian Forint' },
  { code: 'SEK', name: 'Swedish Krona' },
  { code: 'NOK', name: 'Norwegian Krone' },
  { code: 'DKK', name: 'Danish Krone' },
];

const TRANSLIT: Record<string, string> = {
  'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'zh','з':'z','и':'i',
  'й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t',
  'у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'sch','ъ':'','ы':'y',
  'ь':'','э':'e','ю':'yu','я':'ya',
};

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .split('')
    .map(c => TRANSLIT[c] ?? c)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

type SlugStatus = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';

function SlugStatusBadge({ status, labels }: { status: SlugStatus; labels: Record<SlugStatus, string> }) {
  if (status === 'idle') return null;
  const classMap: Record<SlugStatus, string> = {
    idle: '',
    checking: 'text-slate-400',
    available: 'text-emerald-600',
    taken: 'text-red-500',
    invalid: 'text-amber-600',
  };
  return <span className={`text-xs ${classMap[status]}`}>{labels[status]}</span>;
}

export function RegisterForm() {
  const router = useRouter();
  const { t, locale } = useLocale();
  const r = t.register;
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [slug, setSlug] = useState('');
  const [slugManual, setSlugManual] = useState(false);
  const [slugStatus, setSlugStatus] = useState<SlugStatus>('idle');
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const {
    enabled: captchaRequired,
    loading: captchaLoading,
    siteKey: captchaSiteKey,
  } = useTurnstileConfig();

  const slugLabels: Record<SlugStatus, string> = {
    idle: '',
    checking: r.slugChecking,
    available: r.slugAvailable,
    taken: r.slugTaken,
    invalid: r.slugInvalid,
  };

  const checkSlugAvailability = useCallback(async (value: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/auth/check-slug?slug=${encodeURIComponent(value)}`);
      if (!res.ok) return false;
      const data = (await res.json()) as { available?: boolean };
      return !!data.available;
    } catch { return false; }
  }, []);

  const checkSlug = useCallback(async (value: string) => {
    if (!value) { setSlugStatus('idle'); return; }
    if (!SLUG_REGEX.test(value)) { setSlugStatus('invalid'); return; }
    setSlugStatus('checking');

    const available = await checkSlugAvailability(value);
    if (available) {
      setSlugStatus('available');
      return;
    }

    // If auto-generated and taken, try appending a number
    if (!slugManual) {
      const base = value.replace(/-?\d+$/, '').slice(0, 27);
      for (let i = 2; i <= 9; i++) {
        const candidate = `${base}${i}`;
        if (SLUG_REGEX.test(candidate) && await checkSlugAvailability(candidate)) {
          setSlug(candidate);
          setSlugStatus('available');
          return;
        }
      }
    }

    setSlugStatus('taken');
  }, [slugManual, checkSlugAvailability]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => checkSlug(slug), 300);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [slug, checkSlug]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsPending(true);
    setError(null);

    const formData = new FormData(event.currentTarget);
    const password = String(formData.get('adminPassword') ?? '');
    const confirmPassword = String(formData.get('confirmPassword') ?? '');

    if (password !== confirmPassword) { setError(r.errorPasswordMismatch); setIsPending(false); return; }
    const passwordPolicyError = getNewPasswordPolicyError(password);
    if (passwordPolicyError) {
      setError(getNewPasswordPolicyMessage(locale, passwordPolicyError));
      setIsPending(false);
      return;
    }
    if (slug && !SLUG_REGEX.test(slug)) { setError(r.errorInvalidSlug); setIsPending(false); return; }
    if (slugStatus === 'taken') { setError(r.errorSlugTaken); setIsPending(false); return; }
    if (captchaLoading || (captchaRequired && !captchaToken)) { setError(r.errorCaptcha ?? 'Please complete the CAPTCHA'); setIsPending(false); return; }

    const response = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: String(formData.get('companyName') ?? ''),
        country: String(formData.get('country') ?? 'IL'),
        locale: String(formData.get('defaultLocale') ?? locale),
        defaultCurrency: String(formData.get('defaultCurrency') ?? 'USD'),
        adminDisplayName: String(formData.get('adminDisplayName') ?? ''),
        email: String(formData.get('adminLogin') ?? ''),
        password,
        ...(slug ? { slug } : {}),
        ...(captchaToken ? { captchaToken } : {}),
      }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      setError(body?.message ?? r.errorFallback);
      setIsPending(false);
      return;
    }

    const data = (await response.json().catch(() => null)) as { redirectUrl?: string } | null;
    const redirectUrl = data?.redirectUrl || '/onboarding';

    // If redirecting to a different subdomain, use window.location (cross-origin)
    if (redirectUrl.startsWith('http')) {
      window.location.href = redirectUrl;
    } else {
      router.push(redirectUrl);
      router.refresh();
    }
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      {/* Company name — first, auto-generates slug */}
      <label className="login-label grid gap-2 text-sm font-medium">
        {r.companyName}
        <input
          required
          name="companyName"
          autoComplete="organization"
          placeholder="Acme Ltd"
          className="login-input rounded-lg border px-4 py-3 text-sm"
          onChange={(e) => {
            if (!slugManual) {
              const generated = toSlug(e.target.value);
              setSlug(generated);
            }
          }}
        />
      </label>

      {/* Workspace slug — auto-filled from company name, editable */}
      <div className="login-label grid gap-2 text-sm font-medium">
        <span>{r.slugLabel}</span>
        <div className="flex items-center rounded-lg border login-input overflow-hidden">
          <input
            name="slug"
            autoComplete="off"
            spellCheck={false}
            placeholder="my-company"
            value={slug}
            onChange={(e) => {
              setSlugManual(true);
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''));
            }}
            className="min-w-0 flex-1 bg-transparent px-4 py-3 text-sm outline-none"
          />
          <span className="shrink-0 px-4 py-3 text-sm login-subheading border-l login-input select-none">
            .toplegen.com
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs login-subheading">
            {r.slugHint} <strong className="login-heading">{slug || 'company'}</strong>.toplegen.com
          </span>
          <SlugStatusBadge status={slugStatus} labels={slugLabels} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="login-label grid gap-2 text-sm font-medium">
          {r.country}
          <select name="country" defaultValue="IL" className="login-input rounded-lg border px-4 py-3 text-sm">
            {COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>

        <label className="login-label grid gap-2 text-sm font-medium">
          {r.interfaceLocale}
          <select name="defaultLocale" defaultValue={locale} className="login-input rounded-lg border px-4 py-3 text-sm">
            <option value="ru">Русский</option>
            <option value="en">English</option>
            <option value="he">עברית</option>
          </select>
        </label>
      </div>

      <label className="login-label grid gap-2 text-sm font-medium">
        {r.currency}
        <select name="defaultCurrency" defaultValue="USD" className="login-input rounded-lg border px-4 py-3 text-sm">
          {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
        </select>
      </label>

      <label className="login-label grid gap-2 text-sm font-medium">
        {r.yourName}
        <input
          required
          name="adminDisplayName"
          autoComplete="name"
          placeholder={r.namePlaceholder}
          className="login-input rounded-lg border px-4 py-3 text-sm"
        />
      </label>

      <label className="login-label grid gap-2 text-sm font-medium">
        {r.email}
        <input
          required
          type="email"
          name="adminLogin"
          autoComplete="email"
          placeholder="you@company.com"
          className="login-input rounded-lg border px-4 py-3 text-sm"
        />
      </label>

      <div className="login-label grid gap-2 text-sm font-medium">
        <span>{r.password}</span>
        <span className="relative">
          <input
            required
            type={showPassword ? 'text' : 'password'}
            name="adminPassword"
            autoComplete="new-password"
            className="login-input w-full rounded-lg border px-4 py-3 pr-12 text-sm"
          />
          <button type="button" tabIndex={-1} onClick={() => setShowPassword((v) => !v)}
            className="absolute inset-y-0 right-0 flex items-center px-4 login-subheading transition hover:login-heading" aria-label="Toggle password">
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
              {showPassword
                ? <path d="M3 3l14 14M8.46 8.51A3 3 0 0013.5 13.5M6.36 6.37C4.46 7.56 2.97 9.12 2 10c1.73 2.11 4.6 5 8 5a8.3 8.3 0 003.64-.85M9.9 5.07A8.58 8.58 0 0110 5c3.4 0 6.27 2.89 8 5-.6.73-1.36 1.55-2.24 2.24" strokeLinecap="round" strokeLinejoin="round"/>
                : <><path d="M2 10c1.73-2.11 4.6-5 8-5s6.27 2.89 8 5c-1.73 2.11-4.6 5-8 5s-6.27-2.89-8-5z" strokeLinecap="round" strokeLinejoin="round"/><circle cx="10" cy="10" r="3" strokeLinecap="round" strokeLinejoin="round"/></>
              }
            </svg>
          </button>
        </span>
        <span className="text-xs login-subheading">
          {getNewPasswordPolicyMessage(locale)}
        </span>
      </div>

      <label className="login-label grid gap-2 text-sm font-medium">
        {r.confirmPassword}
        <input
          required
          type={showPassword ? 'text' : 'password'}
          name="confirmPassword"
          autoComplete="new-password"
          className="login-input rounded-lg border px-4 py-3 text-sm"
        />
      </label>

      {captchaSiteKey ? (
        <TurnstileWidget
          siteKey={captchaSiteKey}
          onVerify={(token) => setCaptchaToken(token)}
          onExpire={() => setCaptchaToken(null)}
        />
      ) : null}

      {error ? <p className="login-error text-sm">{error}</p> : null}

      <button
        type="submit"
        disabled={isPending || captchaLoading || (captchaRequired && !captchaToken)}
        className="login-btn-primary rounded-lg px-4 py-3 text-sm font-medium"
      >
        {isPending ? r.submitting : r.submit}
      </button>

      <p className="text-center text-sm login-subheading">
        {r.haveAccount}{' '}
        <a href="/login" className="underline login-heading">
          {r.signIn}
        </a>
      </p>
    </form>
  );
}
