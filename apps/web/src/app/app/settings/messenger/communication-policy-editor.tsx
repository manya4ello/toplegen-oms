'use client';

import { useEffect, useState } from 'react';
import type { CommunicationPolicyRecord } from '@/lib/domain';
import { dict, getDir, type Locale } from '@/lib/i18n';

type PolicyForm = Pick<
  CommunicationPolicyRecord,
  'roleCode' | 'channel' | 'action' | 'riskLevel' | 'autonomyMode' | 'isActive'
>;

const EMPTY_POLICY: PolicyForm = {
  roleCode: '*',
  channel: 'email',
  action: 'reply',
  riskLevel: 'normal',
  autonomyMode: 'approval_required',
  isActive: true,
};

interface Props {
  locale: Locale;
  initialPolicies?: CommunicationPolicyRecord[];
}

function policyKey(policy: PolicyForm): string {
  return [policy.roleCode, policy.channel, policy.action, policy.riskLevel].join(':');
}

export function CommunicationPolicyEditor({ locale, initialPolicies }: Props) {
  const copy = dict[locale].messenger;
  const [policies, setPolicies] = useState<CommunicationPolicyRecord[]>(initialPolicies ?? []);
  const [form, setForm] = useState<PolicyForm>(EMPTY_POLICY);
  const [loading, setLoading] = useState(initialPolicies === undefined);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (initialPolicies !== undefined) return;
    let cancelled = false;
    void fetch('/api/proxy/communication/policies', { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('policy load failed');
        return response.json() as Promise<{ items: CommunicationPolicyRecord[] }>;
      })
      .then(({ items }) => {
        if (!cancelled) setPolicies(items);
      })
      .catch(() => {
        if (!cancelled) setMessage({ tone: 'error', text: copy.policyLoadError });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [copy.policyLoadError, initialPolicies]);

  async function savePolicy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch('/api/proxy/communication/policies', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ...form, roleCode: form.roleCode.trim() }),
      });
      const saved = await response.json().catch(() => ({})) as CommunicationPolicyRecord;
      if (!response.ok || !saved.id) throw new Error('policy save failed');
      setPolicies((current) => {
        const key = policyKey(saved);
        const next = current.filter((policy) => policyKey(policy) !== key);
        return [...next, saved].sort((left, right) => policyKey(left).localeCompare(policyKey(right)));
      });
      setForm({ ...EMPTY_POLICY });
      setMessage({ tone: 'success', text: copy.policySaved });
    } catch {
      setMessage({ tone: 'error', text: copy.policySaveError });
    } finally {
      setSaving(false);
    }
  }

  const fieldClass =
    'h-9 w-full rounded-[var(--r-3)] border px-2.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]';
  const fieldStyle = {
    background: 'var(--bg-surface)',
    borderColor: 'var(--border-1)',
    color: 'var(--text-1)',
  };

  const channelLabel = (channel: CommunicationPolicyRecord['channel']) =>
    channel === '*' ? copy.policyAll : channel === 'telegram' ? copy.policyTelegram : channel === 'email' ? copy.policyEmail : channel;
  const actionLabel = (action: CommunicationPolicyRecord['action']) => ({
    '*': copy.policyAll,
    reply: copy.policyReply,
    alert: copy.policyAlert,
    approval: copy.policyApproval,
    delegation: copy.policyDelegation,
    capture: copy.policyCapture,
  })[action];
  const riskLabel = (risk: CommunicationPolicyRecord['riskLevel']) => ({
    '*': copy.policyAll,
    normal: copy.policyNormal,
    attention: copy.policyAttention,
    urgent: copy.policyUrgent,
  })[risk];
  const modeLabel = (mode: CommunicationPolicyRecord['autonomyMode']) => ({
    read_only: copy.policyReadOnly,
    draft_only: copy.policyDraftOnly,
    approval_required: copy.policyApprovalRequired,
    autonomous: copy.policyAutonomous,
  })[mode];

  return (
    <section
      dir={getDir(locale)}
      className="mt-5 border-t pt-5"
      style={{ borderColor: 'var(--border-1)' }}
      aria-labelledby="communication-policy-heading"
    >
      <div className="mb-4">
        <h3 id="communication-policy-heading" className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
          {copy.policyHeading}
        </h3>
        <p className="mt-1 max-w-2xl text-[12px] leading-5" style={{ color: 'var(--text-3)' }}>
          {copy.policyDesc}
        </p>
      </div>

      <form onSubmit={(event) => void savePolicy(event)} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="grid gap-1 text-[11px] font-medium" style={{ color: 'var(--text-2)' }}>
            {copy.policyRole}
            <input
              value={form.roleCode}
              onChange={(event) => setForm((current) => ({ ...current, roleCode: event.target.value }))}
              maxLength={100}
              required
              className={fieldClass}
              style={fieldStyle}
            />
          </label>
          <label className="grid gap-1 text-[11px] font-medium" style={{ color: 'var(--text-2)' }}>
            {copy.policyChannel}
            <select value={form.channel} onChange={(event) => setForm((current) => ({ ...current, channel: event.target.value as PolicyForm['channel'] }))} className={fieldClass} style={fieldStyle}>
              <option value="*">{copy.policyAll}</option>
              <option value="email">{copy.policyEmail}</option>
              <option value="telegram">{copy.policyTelegram}</option>
            </select>
          </label>
          <label className="grid gap-1 text-[11px] font-medium" style={{ color: 'var(--text-2)' }}>
            {copy.policyAction}
            <select value={form.action} onChange={(event) => setForm((current) => ({ ...current, action: event.target.value as PolicyForm['action'] }))} className={fieldClass} style={fieldStyle}>
              <option value="*">{copy.policyAll}</option>
              <option value="reply">{copy.policyReply}</option>
              <option value="alert">{copy.policyAlert}</option>
              <option value="approval">{copy.policyApproval}</option>
              <option value="delegation">{copy.policyDelegation}</option>
              <option value="capture">{copy.policyCapture}</option>
            </select>
          </label>
          <label className="grid gap-1 text-[11px] font-medium" style={{ color: 'var(--text-2)' }}>
            {copy.policyRisk}
            <select value={form.riskLevel} onChange={(event) => setForm((current) => ({ ...current, riskLevel: event.target.value as PolicyForm['riskLevel'] }))} className={fieldClass} style={fieldStyle}>
              <option value="*">{copy.policyAll}</option>
              <option value="normal">{copy.policyNormal}</option>
              <option value="attention">{copy.policyAttention}</option>
              <option value="urgent">{copy.policyUrgent}</option>
            </select>
          </label>
          <label className="grid gap-1 text-[11px] font-medium" style={{ color: 'var(--text-2)' }}>
            {copy.policyMode}
            <select value={form.autonomyMode} onChange={(event) => setForm((current) => ({ ...current, autonomyMode: event.target.value as PolicyForm['autonomyMode'] }))} className={fieldClass} style={fieldStyle}>
              <option value="read_only">{copy.policyReadOnly}</option>
              <option value="draft_only">{copy.policyDraftOnly}</option>
              <option value="approval_required">{copy.policyApprovalRequired}</option>
              <option value="autonomous">{copy.policyAutonomous}</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-2)' }}>
            <input type="checkbox" checked={form.isActive} onChange={(event) => setForm((current) => ({ ...current, isActive: event.target.checked }))} />
            {copy.policyActive}
          </label>
          <button
            type="submit"
            disabled={saving || !form.roleCode.trim()}
            className="h-9 rounded-[var(--r-3)] px-3 text-[12px] font-medium outline-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
            style={{ background: 'var(--accent)', color: 'var(--text-inverse)' }}
          >
            {saving ? copy.policySaving : copy.policySave}
          </button>
        </div>
      </form>

      {message && (
        <p
          role={message.tone === 'error' ? 'alert' : 'status'}
          className="mt-3 rounded-[var(--r-3)] border px-3 py-2 text-[12px]"
          style={{
            background: message.tone === 'error' ? 'var(--tone-critical-bg)' : 'var(--tone-success-bg)',
            borderColor: message.tone === 'error' ? 'var(--tone-critical-bd)' : 'var(--tone-success-bd)',
            color: message.tone === 'error' ? 'var(--tone-critical-fg)' : 'var(--tone-success-fg)',
          }}
        >
          {message.text}
        </p>
      )}

      <div className="mt-4 overflow-x-auto rounded-[var(--r-3)] border" style={{ borderColor: 'var(--border-1)' }}>
        {loading ? (
          <p className="px-3 py-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{copy.policyLoading}</p>
        ) : policies.length === 0 ? (
          <p className="px-3 py-4 text-[12px]" style={{ color: 'var(--text-3)' }}>{copy.policyEmpty}</p>
        ) : (
          <table className="w-full min-w-[720px] text-start text-[11.5px]">
            <thead style={{ background: 'var(--bg-surface-2)', color: 'var(--text-3)' }}>
              <tr>
                {[copy.policyRole, copy.policyChannel, copy.policyAction, copy.policyRisk, copy.policyMode, copy.policyActive, ''].map((label, index) => (
                  <th key={`${label}-${index}`} className="px-3 py-2 text-start font-medium">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {policies.map((policy) => (
                <tr key={policy.id} className="border-t" style={{ borderColor: 'var(--border-1)', color: 'var(--text-2)' }}>
                  <td className="px-3 py-2 font-mono">{policy.roleCode}</td>
                  <td className="px-3 py-2">{channelLabel(policy.channel)}</td>
                  <td className="px-3 py-2">{actionLabel(policy.action)}</td>
                  <td className="px-3 py-2">{riskLabel(policy.riskLevel)}</td>
                  <td className="px-3 py-2">{modeLabel(policy.autonomyMode)}</td>
                  <td className="px-3 py-2">{policy.isActive ? copy.policyActive : '—'}</td>
                  <td className="px-3 py-2 text-end">
                    <button
                      type="button"
                      onClick={() => {
                        setForm({
                          roleCode: policy.roleCode,
                          channel: policy.channel,
                          action: policy.action,
                          riskLevel: policy.riskLevel,
                          autonomyMode: policy.autonomyMode,
                          isActive: policy.isActive,
                        });
                        setMessage(null);
                      }}
                      className="h-7 rounded-[var(--r-3)] border px-2 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                      style={{ borderColor: 'var(--border-2)', background: 'var(--bg-surface)', color: 'var(--text-2)' }}
                    >
                      {copy.policyEdit}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
