'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';

const PLATFORMS = [
  { value: 'telegram', label: 'Telegram' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'max', label: 'Max' },
  { value: 'email', label: 'Email' },
];

const CAPABILITIES = [
  { value: 'order_status', label: 'Order status updates' },
  { value: 'rfq_reply', label: 'RFQ replies' },
  { value: 'rfq_incoming', label: 'Incoming RFQ requests' },
  { value: 'payment_due', label: 'Payment reminders' },
  { value: 'general', label: 'General notifications' },
];

const PLATFORM_LABEL: Record<string, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  max: 'Max',
  email: 'Email',
};

const PLATFORM_HINT: Record<string, string> = {
  telegram: 'Telegram chat ID (e.g. 123456789)',
  whatsapp: 'Phone number with country code (e.g. +972501234567)',
  max: 'Max user ID',
  email: 'Email address',
};

type Channel = {
  id: string;
  platform: string;
  externalId: string;
  label: string | null;
  capabilities: string[];
  isActive: boolean;
};

const EMPTY_FORM = { platform: 'telegram', externalId: '', label: '', capabilities: [] as string[] };

export function ChannelsPanel({ companyId }: { companyId: string }) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Omit<typeof EMPTY_FORM, never>>(EMPTY_FORM);
  const [msg, setMsg] = useState('');
  // BUG-165: confirm the destructive channel delete.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const loadCountRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadCountRef.current;
    try {
      const res = await fetch(`/api/proxy/companies/${companyId}/channels`, { credentials: 'include' });
      if (res.ok && seq === loadCountRef.current) {
        const data = await res.json() as { items: Channel[] };
        setChannels(data.items);
      }
    } finally {
      if (seq === loadCountRef.current) {
        setLoading(false);
      }
    }
  }, [companyId]);

  useEffect(() => { void load(); }, [load]);

  function toggleCap(caps: string[], val: string): string[] {
    return caps.includes(val) ? caps.filter((c) => c !== val) : [...caps, val];
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!form.externalId.trim()) return;
    setSaving(true);
    setMsg('');
    try {
      const res = await fetch(`/api/proxy/companies/${companyId}/channels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform: form.platform, externalId: form.externalId.trim(), label: form.label.trim() || undefined, capabilities: form.capabilities }),
      });
      if (res.ok) {
        setForm(EMPTY_FORM);
        setMsg('Channel added.');
        await load();
      } else {
        setMsg('Failed to add channel.');
      }
    } finally {
      setSaving(false);
    }
  }

  function startEdit(ch: Channel) {
    setEditId(ch.id);
    setEditForm({ platform: ch.platform, externalId: ch.externalId, label: ch.label ?? '', capabilities: ch.capabilities });
  }

  async function handleUpdate(channelId: string) {
    setSaving(true);
    setMsg('');
    try {
      const res = await fetch(`/api/proxy/companies/${companyId}/channels/${channelId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform: editForm.platform, externalId: editForm.externalId.trim(), label: editForm.label.trim() || undefined, capabilities: editForm.capabilities }),
      });
      if (res.ok) {
        setEditId(null);
        setMsg('Saved.');
        await load();
      } else {
        setMsg('Failed to save.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(ch: Channel) {
    await fetch(`/api/proxy/companies/${companyId}/channels/${ch.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ isActive: !ch.isActive }),
    });
    await load();
  }

  async function handleDelete(channelId: string) {
    setMsg('');
    try {
      const res = await fetch(`/api/proxy/companies/${companyId}/channels/${channelId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        setMsg('Failed to delete channel.');
        return;
      }
      await load();
    } catch {
      setMsg('Network error — please try again.');
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
        Communication Channels
      </p>
      <p className="mt-1 text-sm text-slate-500">
        Messenger and email channels for this client — configure what can be sent per channel.
      </p>

      {/* Add channel form */}
      <form onSubmit={(e) => void handleCreate(e)} className="mt-5 grid gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
        <p className="text-sm font-medium text-slate-700">Add channel</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <label className="text-xs font-medium text-slate-600">Platform</label>
            <select
              value={form.platform}
              onChange={(e) => setForm((f) => ({ ...f, platform: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
            >
              {PLATFORMS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <label className="text-xs font-medium text-slate-600">
              {PLATFORM_HINT[form.platform] ?? 'Identifier'}
            </label>
            <input
              type="text"
              value={form.externalId}
              onChange={(e) => setForm((f) => ({ ...f, externalId: e.target.value }))}
              placeholder={PLATFORM_HINT[form.platform] ?? ''}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
            />
          </div>
        </div>
        <div className="grid gap-1.5">
          <label className="text-xs font-medium text-slate-600">Label (optional)</label>
          <input
            type="text"
            value={form.label}
            onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
            placeholder="e.g. Main buyer, Logistics dept."
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
          />
        </div>
        <div className="grid gap-1.5">
          <p className="text-xs font-medium text-slate-600">Capabilities</p>
          <div className="flex flex-wrap gap-2">
            {CAPABILITIES.map((cap) => (
              <label key={cap.value} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 transition hover:border-slate-400">
                <input
                  type="checkbox"
                  className="h-3 w-3 accent-slate-950"
                  checked={form.capabilities.includes(cap.value)}
                  onChange={() => setForm((f) => ({ ...f, capabilities: toggleCap(f.capabilities, cap.value) }))}
                />
                {cap.label}
              </label>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={saving || !form.externalId.trim()}
            className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
          >
            {saving ? 'Adding...' : 'Add channel'}
          </button>
          {msg && <span className="text-sm text-slate-500">{msg}</span>}
        </div>
      </form>

      {/* Channel list */}
      {loading ? (
        <p className="mt-4 text-sm text-slate-400">Loading...</p>
      ) : channels.length === 0 ? (
        <p className="mt-4 text-sm text-slate-400">No channels configured yet.</p>
      ) : (
        <ol className="mt-4 grid gap-3">
          {channels.map((ch) => (
            <li key={ch.id} className={`overflow-hidden rounded-lg border px-5 py-4 ${ch.isActive ? 'border-slate-200 bg-slate-50' : 'border-slate-100 bg-white opacity-60'}`}>
              {editId === ch.id ? (
                <div className="grid gap-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <label className="text-xs font-medium text-slate-600">Platform</label>
                      <select
                        value={editForm.platform}
                        onChange={(e) => setEditForm((f) => ({ ...f, platform: e.target.value }))}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                      >
                        {PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                      </select>
                    </div>
                    <div className="grid gap-1.5">
                      <label className="text-xs font-medium text-slate-600">Identifier</label>
                      <input
                        type="text"
                        value={editForm.externalId}
                        onChange={(e) => setEditForm((f) => ({ ...f, externalId: e.target.value }))}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                      />
                    </div>
                  </div>
                  <div className="grid gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Label</label>
                    <input
                      type="text"
                      value={editForm.label}
                      onChange={(e) => setEditForm((f) => ({ ...f, label: e.target.value }))}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {CAPABILITIES.map((cap) => (
                      <label key={cap.value} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          className="h-3 w-3 accent-slate-950"
                          checked={editForm.capabilities.includes(cap.value)}
                          onChange={() => setEditForm((f) => ({ ...f, capabilities: toggleCap(f.capabilities, cap.value) }))}
                        />
                        {cap.label}
                      </label>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void handleUpdate(ch.id)}
                      disabled={saving}
                      className="rounded-full bg-slate-950 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
                    >
                      Save
                    </button>
                    <button
                      onClick={() => setEditId(null)}
                      className="rounded-full border border-slate-300 px-4 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-950"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-slate-950 px-2.5 py-1 text-xs font-medium uppercase tracking-[0.15em] text-white">
                        {PLATFORM_LABEL[ch.platform] ?? ch.platform}
                      </span>
                      {ch.label && <span className="text-sm font-medium text-slate-800">{ch.label}</span>}
                      {!ch.isActive && (
                        <span className="rounded-full border border-slate-300 px-2 py-0.5 text-xs text-slate-500">Inactive</span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-slate-500">{ch.externalId}</p>
                    {ch.capabilities.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {ch.capabilities.map((cap) => (
                          <span key={cap} className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs text-slate-600">
                            {CAPABILITIES.find((c) => c.value === cap)?.label ?? cap}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <button
                      onClick={() => startEdit(ch)}
                      className="rounded-full border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => void handleToggleActive(ch)}
                      className="rounded-full border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-slate-950"
                    >
                      {ch.isActive ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(ch.id)}
                      className="rounded-full border border-red-200 px-3 py-1 text-xs font-medium text-red-600 transition hover:border-red-400 hover:bg-red-50"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <ConfirmDialog
        open={confirmDeleteId !== null}
        title="Delete this channel?"
        body="The company will no longer receive or send messages on this channel. This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={() => {
          const id = confirmDeleteId;
          setConfirmDeleteId(null);
          if (id) void handleDelete(id);
        }}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </section>
  );
}
