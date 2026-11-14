'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';

const VALID_STATUSES = ['trial_active', 'active', 'trial_expired', 'suspended'];
const VALID_PLANS = ['trial', 'starter', 'growth', 'enterprise'];
const VALID_LOCALES = [
  { code: 'ru', label: 'Русский' },
  { code: 'en', label: 'English' },
  { code: 'he', label: 'עברית' },
] as const;

// 2-letter ISO country codes mirrored from the registration form so super_admin
// migration sees the same options as a fresh tenant pick. Hard list (not free
// text) because typo'd country codes silently break VAT defaults / currency
// provider routing — see BUG-108 / BUG-109.
const COUNTRIES = [
  { code: 'IL', name: 'Israel' },
  { code: 'RU', name: 'Russia' },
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
  { code: 'CN', name: 'China' },
  { code: 'JP', name: 'Japan' },
  { code: 'KR', name: 'South Korea' },
  { code: 'IN', name: 'India' },
  { code: 'TH', name: 'Thailand' },
  { code: 'SG', name: 'Singapore' },
  { code: 'AU', name: 'Australia' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'CA', name: 'Canada' },
  { code: 'MX', name: 'Mexico' },
  { code: 'BR', name: 'Brazil' },
  { code: 'AR', name: 'Argentina' },
  { code: 'ZA', name: 'South Africa' },
  { code: 'CY', name: 'Cyprus' },
] as const;

const CURRENCIES = [
  { code: 'USD', name: 'US Dollar' },
  { code: 'EUR', name: 'Euro' },
  { code: 'ILS', name: 'Israeli Shekel' },
  { code: 'GBP', name: 'British Pound' },
  { code: 'RUB', name: 'Russian Ruble' },
  { code: 'CHF', name: 'Swiss Franc' },
  { code: 'UAH', name: 'Ukrainian Hryvnia' },
  { code: 'KZT', name: 'Kazakh Tenge' },
  { code: 'GEL', name: 'Georgian Lari' },
  { code: 'TRY', name: 'Turkish Lira' },
  { code: 'AED', name: 'UAE Dirham' },
  { code: 'SAR', name: 'Saudi Riyal' },
  { code: 'CNY', name: 'Chinese Yuan' },
  { code: 'JPY', name: 'Japanese Yen' },
  { code: 'KRW', name: 'South Korean Won' },
  { code: 'INR', name: 'Indian Rupee' },
  { code: 'SGD', name: 'Singapore Dollar' },
  { code: 'AUD', name: 'Australian Dollar' },
  { code: 'CAD', name: 'Canadian Dollar' },
  { code: 'BRL', name: 'Brazilian Real' },
  { code: 'PLN', name: 'Polish Zloty' },
  { code: 'CZK', name: 'Czech Koruna' },
  { code: 'SEK', name: 'Swedish Krona' },
  { code: 'NOK', name: 'Norwegian Krone' },
] as const;

const STATUS_COLORS: Record<string, string> = {
  trial_active: 'bg-amber-100 text-amber-800',
  active: 'bg-green-100 text-green-800',
  trial_expired: 'bg-red-100 text-red-800',
  suspended: 'bg-slate-200 text-slate-700',
};

interface Tenant {
  id: string;
  name: string;
  slug: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  plan: string;
  status: string;
  onboardingCompleted: boolean;
  trialEndsAt: string | null;
  isTestTenant: boolean;
  frozenAt: string | null;
  frozenById: string | null;
  createdAt: string;
  userCount: number;
  portalUserCount: number;
}

interface LifecycleLogEntry {
  id: string;
  tenantId: string;
  tenantName: string;
  event: string;
  actorId: string;
  actorType: string;
  actorEmail: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export function TenantStatusForm({
  tenant,
  isSuperAdmin,
}: {
  tenant: Tenant;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: tenant.name,
    status: tenant.status,
    plan: tenant.plan,
    trialEndsAt: tenant.trialEndsAt ? tenant.trialEndsAt.slice(0, 10) : '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSuccess(false);
    const body: Record<string, string> = {};
    if (form.name.trim() !== tenant.name) body.name = form.name.trim();
    if (form.status !== tenant.status) body.status = form.status;
    if (form.plan !== tenant.plan) body.plan = form.plan;
    if (form.trialEndsAt !== (tenant.trialEndsAt ? tenant.trialEndsAt.slice(0, 10) : '')) {
      body.trialEndsAt = form.trialEndsAt || '';
    }

    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenant.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json() as { message?: string };
      if (!res.ok) {
        setError(data.message ?? 'Failed to update tenant');
      } else {
        setSuccess(true);
        router.refresh();
        setTimeout(() => setSuccess(false), 3000);
      }
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  }

  if (!isSuperAdmin) {
    return (
      <div className="rounded-lg border border-slate-100 bg-slate-50 p-5 text-sm text-slate-500">
        Status management is restricted to super_admin accounts.
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="mb-4 text-sm font-semibold text-slate-800">Manage Tenant</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Name</label>
          <input
            value={form.name}
            onChange={(e) => setForm((c) => ({ ...c, name: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Status</label>
          <select
            value={form.status}
            onChange={(e) => setForm((c) => ({ ...c, status: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100"
          >
            {VALID_STATUSES.map((s) => (
              <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Plan</label>
          <select
            value={form.plan}
            onChange={(e) => setForm((c) => ({ ...c, plan: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100"
          >
            {VALID_PLANS.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Trial ends at</label>
          <input
            type="date"
            value={form.trialEndsAt}
            onChange={(e) => setForm((c) => ({ ...c, trialEndsAt: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100"
          />
        </div>
      </div>
      {error && <p className="mt-3 text-xs text-red-600">{error}</p>}
      {success && <p className="mt-3 text-xs text-green-700">Saved successfully.</p>}
      <button
        onClick={handleSave}
        disabled={saving}
        className="mt-4 rounded-full bg-slate-950 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 hover:bg-slate-800 transition"
      >
        {saving ? 'Saving…' : 'Save changes'}
      </button>
    </div>
  );
}

/**
 * Region migration form — country / locale / default currency. Lives in
 * the Configuration tab (not Danger zone) since it's a config change, not
 * a destructive op. Save still requires super_admin on the API; if the
 * caller isn't super_admin we render the form read-only with a notice.
 */
export function TenantRegionForm({
  tenant,
  isSuperAdmin,
}: {
  tenant: Tenant;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    country: tenant.country,
    defaultLocale: tenant.defaultLocale,
    defaultCurrency: tenant.defaultCurrency,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSuccess(false);
    const body: Record<string, string> = {};
    if (form.country.trim().toUpperCase() !== tenant.country.toUpperCase()) {
      body.country = form.country.trim().toUpperCase();
    }
    if (form.defaultLocale !== tenant.defaultLocale) body.defaultLocale = form.defaultLocale;
    if (form.defaultCurrency.trim().toUpperCase() !== tenant.defaultCurrency.toUpperCase()) {
      body.defaultCurrency = form.defaultCurrency.trim().toUpperCase();
    }
    if (Object.keys(body).length === 0) {
      setSaving(false);
      setSuccess(true);
      setTimeout(() => setSuccess(false), 2000);
      return;
    }
    if (body.country && body.country !== tenant.country) {
      const ok = window.confirm(
        `Change tenant country from ${tenant.country} to ${body.country}?\n\nThis affects VAT defaults, currency rate provider, and legal documents. Existing VAT rules and exchange rates already in the DB are NOT migrated automatically — you will need to clean them up manually.`,
      );
      if (!ok) {
        setSaving(false);
        return;
      }
    }
    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenant.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json() as { message?: string };
      if (!res.ok) {
        setError(data.message ?? 'Failed to update region');
      } else {
        setSuccess(true);
        router.refresh();
        setTimeout(() => setSuccess(false), 3000);
      }
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="mb-1 text-sm font-semibold text-slate-800">Region & locale</h2>
      <p className="mb-4 text-xs text-slate-500">
        Country drives VAT defaults and the currency rate provider. Default
        locale and currency drive new documents and reporting.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Country</label>
          <select
            value={form.country}
            onChange={(e) => setForm((c) => ({ ...c, country: e.target.value }))}
            disabled={!isSuperAdmin}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100 disabled:bg-slate-50 disabled:text-slate-500"
          >
            {!COUNTRIES.some((c) => c.code === form.country) && form.country && (
              <option value={form.country}>{form.country} (legacy)</option>
            )}
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Default locale</label>
          <select
            value={form.defaultLocale}
            onChange={(e) => setForm((c) => ({ ...c, defaultLocale: e.target.value }))}
            disabled={!isSuperAdmin}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100 disabled:bg-slate-50 disabled:text-slate-500"
          >
            {VALID_LOCALES.map((l) => (
              <option key={l.code} value={l.code}>{l.label} ({l.code})</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Default currency</label>
          <select
            value={form.defaultCurrency}
            onChange={(e) => setForm((c) => ({ ...c, defaultCurrency: e.target.value }))}
            disabled={!isSuperAdmin}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100 disabled:bg-slate-50 disabled:text-slate-500"
          >
            {!CURRENCIES.some((c) => c.code === form.defaultCurrency) && form.defaultCurrency && (
              <option value={form.defaultCurrency}>{form.defaultCurrency} (legacy)</option>
            )}
            {CURRENCIES.map((c) => (
              <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
            ))}
          </select>
        </div>
      </div>
      {!isSuperAdmin ? (
        <p className="mt-3 text-xs text-slate-500">
          Read-only — only super_admin can change region. Re-login may refresh your role.
        </p>
      ) : (
        <>
          {error && <p className="mt-3 text-xs text-red-600">{error}</p>}
          {success && <p className="mt-3 text-xs text-green-700">Saved successfully.</p>}
          <button
            onClick={handleSave}
            disabled={saving}
            className="mt-4 rounded-full bg-slate-950 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 hover:bg-slate-800 transition"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </>
      )}
    </div>
  );
}

export function TenantDeleteButton({
  tenant,
  isSuperAdmin,
}: {
  tenant: Tenant;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isSuperAdmin) return null;

  async function handleDelete() {
    if (!confirm(`Permanently delete tenant "${tenant.name}"?\n\nThis will remove all associated users and data. This action cannot be undone.`)) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenant.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json() as { message?: string };
        setError(data.message ?? 'Failed to delete tenant');
        setDeleting(false);
        return;
      }
      router.push('/internal/tenants');
    } catch {
      setError('Network error');
      setDeleting(false);
    }
  }

  return (
    <div className="mt-6 rounded-lg border border-red-100 bg-red-50 p-5">
      <h2 className="mb-1 text-sm font-semibold text-red-800">Danger Zone</h2>
      <p className="mb-3 text-xs text-red-600">
        Permanent deletion will remove the tenant and cascade to all associated users and data.
      </p>
      {error && <p className="mb-2 text-xs text-red-700">{error}</p>}
      <button
        onClick={handleDelete}
        disabled={deleting}
        className="rounded-full bg-red-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 transition"
      >
        {deleting ? 'Deleting…' : 'Delete tenant'}
      </button>
    </div>
  );
}

const EVENT_LABELS: Record<string, { label: string; color: string }> = {
  frozen: { label: 'Frozen', color: 'bg-blue-100 text-blue-800' },
  reactivated: { label: 'Reactivated', color: 'bg-green-100 text-green-800' },
  deleted_permanent: { label: 'Deleted', color: 'bg-red-100 text-red-800' },
  trial_extended: { label: 'Trial extended', color: 'bg-amber-100 text-amber-800' },
  status_changed: { label: 'Status changed', color: 'bg-slate-100 text-slate-600' },
};

/**
 * BUG-127 — dedicated atomic "Extend trial" action. The generic status form
 * lets a super_admin edit `trialEndsAt` and `status` independently, so it was
 * easy to push the date out but leave status at `trial_expired` — TenantGuard
 * keys only on status, so the tenant stayed blocked (402) and the operator had
 * to fall back to a raw SQL UPDATE. This sets both at once via one endpoint.
 */
export function TenantExtendTrialForm({
  tenant,
  isSuperAdmin,
}: {
  tenant: Tenant;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const defaultDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const currentEndIsFuture =
    !!tenant.trialEndsAt && new Date(tenant.trialEndsAt).getTime() > Date.now();
  const [trialEndsAt, setTrialEndsAt] = useState(
    currentEndIsFuture ? tenant.trialEndsAt!.slice(0, 10) : defaultDate,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  if (!isSuperAdmin) return null;

  async function handleExtend() {
    setError(null);
    setSuccess(false);
    if (!trialEndsAt || new Date(trialEndsAt).getTime() <= Date.now()) {
      setError('Pick a date in the future.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenant.id}/extend-trial`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trialEndsAt }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? 'Failed to extend trial');
      } else {
        setSuccess(true);
        router.refresh();
        setTimeout(() => setSuccess(false), 3000);
      }
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  }

  const isExpired = tenant.status === 'trial_expired';

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 shadow-sm">
      <h2 className="mb-1 text-sm font-semibold text-amber-900">Extend trial</h2>
      <p className="mb-4 text-xs text-amber-700">
        {isExpired
          ? 'This tenant is blocked (trial expired). Extending sets the status back to trial_active and unblocks all users immediately — no manual SQL needed.'
          : 'Set a new trial end date. Status is set to trial_active so the tenant stays unblocked.'}
      </p>
      <div className="flex items-end gap-3">
        <div className="max-w-[220px] flex-1">
          <label className="mb-1 block text-xs font-medium text-amber-800">New trial end date</label>
          <input
            type="date"
            value={trialEndsAt}
            onChange={(e) => setTrialEndsAt(e.target.value)}
            className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-100"
          />
        </div>
        <button
          onClick={handleExtend}
          disabled={saving}
          className="rounded-full bg-amber-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-amber-700 disabled:opacity-50"
        >
          {saving ? 'Extending…' : 'Extend trial'}
        </button>
      </div>
      {error && <p className="mt-3 text-xs text-red-600">{error}</p>}
      {success && <p className="mt-3 text-xs text-green-700">Trial extended — tenant is active.</p>}
    </div>
  );
}

export function TenantFreezeButton({
  tenant,
  isSuperAdmin,
}: {
  tenant: Tenant;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isSuperAdmin) return null;

  const isFrozen = !!tenant.frozenAt;

  async function handleAction() {
    const action = isFrozen ? 'reactivate' : 'freeze';
    const confirmMsg = isFrozen
      ? `Reactivate tenant "${tenant.name}"?\n\nThis will restore full access for all users.`
      : `Freeze tenant "${tenant.name}"?\n\nThis will deactivate the tenant. Users will not be able to access their data.`;
    if (!confirm(confirmMsg)) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenant.id}/${action}`, {
        method: 'POST',
      });
      if (!res.ok) {
        const data = await res.json() as { message?: string };
        setError(data.message ?? `Failed to ${action} tenant`);
      } else {
        router.refresh();
      }
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={`mt-6 rounded-lg border p-5 ${isFrozen ? 'border-green-100 bg-green-50' : 'border-blue-100 bg-blue-50'}`}>
      <h2 className={`mb-1 text-sm font-semibold ${isFrozen ? 'text-green-800' : 'text-blue-800'}`}>
        {isFrozen ? 'Tenant is frozen' : 'Freeze tenant'}
      </h2>
      <p className={`mb-3 text-xs ${isFrozen ? 'text-green-600' : 'text-blue-600'}`}>
        {isFrozen
          ? `Frozen since ${new Date(tenant.frozenAt!).toLocaleDateString('en-GB')}. Reactivate to restore access.`
          : 'Freezing will deactivate the tenant without deleting data.'}
      </p>
      {error && <p className="mb-2 text-xs text-red-700">{error}</p>}
      <button
        onClick={handleAction}
        disabled={loading}
        className={`rounded-full px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 transition ${
          isFrozen
            ? 'bg-green-600 hover:bg-green-700'
            : 'bg-blue-600 hover:bg-blue-700'
        }`}
      >
        {loading
          ? (isFrozen ? 'Reactivating...' : 'Freezing...')
          : (isFrozen ? 'Reactivate tenant' : 'Freeze tenant')}
      </button>
    </div>
  );
}

export function TenantLifecycleLogSection({ tenantId }: { tenantId: string }) {
  const [logs, setLogs] = useState<LifecycleLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenantId}/lifecycle-log`);
      if (!res.ok) {
        setError('Failed to load lifecycle log');
        return;
      }
      const data = await res.json() as { items: LifecycleLogEntry[] };
      setLogs(data.items);
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  return (
    <div className="mt-6 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold text-slate-800">Lifecycle log</h2>
      {loading && <p className="text-xs text-slate-400">Loading...</p>}
      {error && <p className="text-xs text-red-600">{error}</p>}
      {!loading && !error && logs.length === 0 && (
        <p className="text-xs text-slate-400">No lifecycle events yet.</p>
      )}
      {!loading && logs.length > 0 && (
        <div className="space-y-2">
          {logs.map((log) => {
            const ev = EVENT_LABELS[log.event] ?? { label: log.event, color: 'bg-slate-100 text-slate-600' };
            return (
              <div key={log.id} className="flex items-start gap-3 rounded-lg border border-slate-100 px-3 py-2 text-xs">
                <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 font-medium ${ev.color}`}>
                  {ev.label}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-slate-700">
                    by <span className="font-medium">{log.actorEmail}</span>
                    {' '}({log.actorType.replace(/_/g, ' ')})
                  </p>
                  <p className="text-slate-400">
                    {new Date(log.createdAt).toLocaleString('en-GB', {
                      day: '2-digit', month: 'short', year: 'numeric',
                      hour: '2-digit', minute: '2-digit',
                    })}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// FEAT-092 — quota form (PATCH /admin/tenants/:id/quota). Super_admin only.
// Shown in the Danger zone tab.
export function TenantQuotaForm({
  tenant,
  isSuperAdmin,
}: {
  tenant: { id: string; storageQuotaBytes: number; storageUsedBytes: number };
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const initialMB = Math.round(Number(tenant.storageQuotaBytes) / 1048576);
  const [quotaMB, setQuotaMB] = useState(String(initialMB));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  if (!isSuperAdmin) return null;

  async function handleSave() {
    const n = Number(quotaMB);
    if (!Number.isFinite(n) || n < 0) {
      setError('Quota must be a non-negative number of MB');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(false);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tenants/${tenant.id}/quota`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quotaBytes: n * 1048576 }),
      });
      const data = await res.json() as { message?: string };
      if (!res.ok) {
        setError(data.message ?? 'Failed to update quota');
      } else {
        setSuccess(true);
        router.refresh();
        setTimeout(() => setSuccess(false), 3000);
      }
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  }

  const usedMB = Math.round(Number(tenant.storageUsedBytes) / 1048576);

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="mb-4 text-sm font-semibold text-slate-800">Storage quota</h2>
      <p className="mb-3 text-xs text-slate-500">
        Currently using <strong className="font-mono">{usedMB} MB</strong>. Reducing the quota
        below the current usage will not delete data — it will only block new uploads.
      </p>
      <div className="flex items-end gap-3">
        <div className="flex-1">
          <label className="mb-1 block text-xs font-medium text-slate-500">Quota (MB)</label>
          <input
            type="number"
            min={0}
            value={quotaMB}
            onChange={(e) => setQuotaMB(e.target.value)}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-100"
          />
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="rounded-full bg-slate-950 px-4 py-2 text-xs font-medium text-white disabled:opacity-50 hover:bg-slate-800 transition"
        >
          {saving ? 'Saving…' : 'Update quota'}
        </button>
      </div>
      {error && <p className="mt-3 text-xs text-red-600">{error}</p>}
      {success && <p className="mt-3 text-xs text-green-700">Quota updated.</p>}
    </div>
  );
}

export { STATUS_COLORS };
