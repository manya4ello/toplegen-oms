import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { PricingRulesWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { PricingManager } from './pricing-manager';
import { PricingTiersPanel } from './pricing-tiers-panel';

export default async function PricingSettingsPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  let workspace: PricingRulesWorkspace;

  try {
    workspace = await apiFetch<PricingRulesWorkspace>('/pricing/rules', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/app');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Pricing</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">Pricing rules</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-text-2">
              Configure markup and margin rules by scope (global, manufacturer, category, client).
              {workspace.globalRule && (
                <> Default rule: <strong>{workspace.globalRule.name}</strong> — {workspace.globalRule.ruleValue}% {workspace.globalRule.ruleType === 'markup_pct' ? 'markup' : 'margin'}.</>
              )}
            </p>
          </div>
        </header>

        <PricingManager workspace={workspace} />
        <PricingTiersPanel />
      </section>
    </main>
  );
}
