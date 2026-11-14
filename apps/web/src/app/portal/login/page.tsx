import { redirect } from 'next/navigation';
import { PortalLoginForm } from './portal-login-form';
import { getPortalSessionToken } from "@/lib/session";
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';

export default async function PortalLoginPage() {
  const token = await getPortalSessionToken();

  if (token) {
    redirect('/portal');
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-blue-50 to-slate-100 px-6 py-12">
      <section className="w-full max-w-md rounded-lg border border-white/70 bg-white/90 p-8 shadow-[0_24px_80px_rgba(15,23,42,0.12)]">
        <div className="mb-8 space-y-2">
          <p className="font-mono text-xs uppercase tracking-[0.24em] text-blue-500">
            Customer Portal
          </p>
          <h1 className="text-3xl font-semibold tracking-[-0.04em] text-slate-950">
            Sign in to your account
          </h1>
          <p className="text-sm text-slate-500">
            Access your orders, shipments, and balance.
          </p>
        </div>
        <PortalLoginForm registrationAvailable={!isSingleCompanyWebDeployment()} />
      </section>
    </main>
  );
}
