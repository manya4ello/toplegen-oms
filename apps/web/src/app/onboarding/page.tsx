'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CompanyLogo } from '@/components/company-logo';

// ── Progress bar ──────────────────────────────────────────────────────────────

function ProgressBar({ step, total }: { step: number; total: number }) {
  return (
    <div className="flex gap-2 mb-8">
      {Array.from({ length: total }, (_, i) => (
        <div
          key={i}
          className="h-1 flex-1 rounded-full transition-all duration-300"
          style={{
            background: i < step ? 'var(--login-btn-bg)' : 'var(--login-input-border)',
          }}
        />
      ))}
    </div>
  );
}

// ── Step 1: Configure company ─────────────────────────────────────────────────

function Step1({
  companyName,
  onNext,
}: {
  companyName: string;
  onNext: (name: string) => void;
}) {
  const [name, setName] = useState(companyName);
  const [isPending, setIsPending] = useState(false);

  function handleNext() {
    setIsPending(true);
    onNext(name);
  }

  return (
    <div className="grid gap-6">
      <div className="space-y-1">
        <p className="login-subheading font-mono text-xs uppercase tracking-[0.22em]">
          Шаг 1 из 3
        </p>
        <h2 className="login-heading text-2xl font-semibold tracking-[-0.03em]">
          Настройте компанию
        </h2>
        <p className="text-sm login-subheading">
          Укажите название — оно будет отображаться в интерфейсе и документах.
        </p>
      </div>

      <label className="login-label grid gap-2 text-sm font-medium">
        Название компании
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Acme Ltd"
          className="login-input rounded-lg border px-4 py-3 text-sm"
        />
      </label>

      <div className="grid gap-3">
        <label className="login-label grid gap-2 text-sm font-medium">
          Логотип
          <div
            className="login-input rounded-lg border px-4 py-6 text-sm text-center cursor-pointer"
            onClick={() => document.getElementById('logo-upload')?.click()}
          >
            <input
              id="logo-upload"
              type="file"
              accept="image/png,image/svg+xml,image/webp"
              className="hidden"
            />
            <span className="text-2xl block mb-1">🖼</span>
            <span className="login-subheading text-xs">
              PNG, SVG или WebP · макс. 200 КБ
            </span>
          </div>
        </label>
        <button
          type="button"
          className="text-sm login-subheading underline text-center"
          onClick={handleNext}
        >
          Пропустить загрузку логотипа
        </button>
      </div>

      <button
        type="button"
        disabled={isPending}
        onClick={handleNext}
        className="login-btn-primary rounded-lg px-4 py-3 text-sm font-medium"
      >
        Далее →
      </button>
    </div>
  );
}

// ── Step 2: Invite team members ───────────────────────────────────────────────

function Step2({ onNext }: { onNext: () => void }) {
  return (
    <div className="grid gap-6">
      <div className="space-y-1">
        <p className="login-subheading font-mono text-xs uppercase tracking-[0.22em]">
          Шаг 2 из 3
        </p>
        <h2 className="login-heading text-2xl font-semibold tracking-[-0.03em]">
          Добавьте первых сотрудников
        </h2>
        <p className="text-sm login-subheading leading-6">
          Пригласите коллег. Вы всегда сможете сделать это позже в{' '}
          <strong className="login-label">Настройки → Пользователи</strong>.
        </p>
      </div>

      <div
        className="rounded-lg border px-6 py-8 text-center"
        style={{ borderColor: 'var(--login-input-border)' }}
      >
        <span className="text-3xl block mb-3">👥</span>
        <p className="login-subheading text-sm">
          Добавление пользователей будет доступно после завершения настройки.
        </p>
      </div>

      <button
        type="button"
        onClick={onNext}
        className="login-btn-primary rounded-lg px-4 py-3 text-sm font-medium"
      >
        Пропустить →
      </button>
    </div>
  );
}

// ── Step 3: All done ──────────────────────────────────────────────────────────

function Step3({ onFinish }: { onFinish: () => void }) {
  const [isPending, setIsPending] = useState(false);

  function handleFinish() {
    setIsPending(true);
    onFinish();
  }

  return (
    <div className="grid gap-6 text-center">
      <div className="space-y-1">
        <p className="login-subheading font-mono text-xs uppercase tracking-[0.22em]">
          Шаг 3 из 3
        </p>
      </div>

      <div className="py-4">
        <div className="text-6xl mb-4">🚀</div>
        <h2 className="login-heading text-2xl font-semibold tracking-[-0.03em] mb-2">
          Всё готово!
        </h2>
        <p className="text-sm login-subheading leading-6">
          Ваш аккаунт настроен.<br />
          Добро пожаловать в Toplegen!
        </p>
      </div>

      <button
        type="button"
        disabled={isPending}
        onClick={handleFinish}
        className="login-btn-primary rounded-lg px-4 py-3 text-sm font-medium"
      >
        {isPending ? 'Открываем...' : 'Начать работу'}
      </button>
    </div>
  );
}

// ── Main onboarding page ──────────────────────────────────────────────────────

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [companyName, setCompanyName] = useState('');
  const [isCheckingSession, setIsCheckingSession] = useState(true);

  // Check if onboarding is already completed
  useEffect(() => {
    async function checkOnboardingStatus() {
      try {
        const res = await fetch('/api/tenants/me');
        if (res.ok) {
          const data = (await res.json()) as { tenant?: { onboardingCompleted?: boolean; name?: string } };
          if (data.tenant?.onboardingCompleted) {
            router.replace('/app');
            return;
          }
          if (data.tenant?.name) {
            setCompanyName(data.tenant.name);
          }
        } else if (res.status === 401) {
          router.replace('/login');
          return;
        }
      } catch {
        // If fetch fails, continue with onboarding
      }
      setIsCheckingSession(false);
    }

    void checkOnboardingStatus();
  }, [router]);

  async function handleFinish() {
    try {
      await fetch('/api/tenants/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onboardingCompleted: true }),
      });
    } catch {
      // Best-effort — redirect regardless
    }
    router.push('/app');
  }

  if (isCheckingSession) {
    return (
      <main className="login-page flex min-h-screen items-center justify-center px-6 py-12">
        <div className="login-subheading text-sm">Загрузка...</div>
      </main>
    );
  }

  return (
    <main className="login-page flex min-h-screen items-center justify-center px-6 py-12">
      <section
        className="login-card w-full max-w-[480px] overflow-hidden rounded-lg border px-8 py-10 md:px-10"
      >
        {/* Logo */}
        <div className="mb-6">
          <CompanyLogo variant="light" height={26} />
        </div>

        {/* Progress */}
        <ProgressBar step={step} total={3} />

        {/* Steps */}
        {step === 1 && (
          <Step1
            companyName={companyName}
            onNext={(name) => {
              setCompanyName(name);
              setStep(2);
            }}
          />
        )}
        {step === 2 && (
          <Step2 onNext={() => setStep(3)} />
        )}
        {step === 3 && (
          <Step3 onFinish={handleFinish} />
        )}
      </section>
    </main>
  );
}
