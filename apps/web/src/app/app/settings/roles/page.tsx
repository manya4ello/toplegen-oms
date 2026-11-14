'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';

interface RoleCatalogItem {
  code: string;
  displayName: string;
  description: string;
  permissions: string[];
  isSystem: boolean;
  assignedUsersCount: number;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`/api/proxy${path}`, options);
  if (!res.ok) {
    const err = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(err?.message ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// Derive the full known permission set from all roles so editors can toggle them
function buildPermissionSet(roles: RoleCatalogItem[]): string[] {
  const set = new Set<string>();
  for (const role of roles) {
    for (const p of role.permissions) {
      set.add(p);
    }
  }
  return Array.from(set).sort();
}

export default function RolesSettingsPage() {
  const [roles, setRoles] = useState<RoleCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [globalMessage, setGlobalMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Expanded role code
  const [expandedCode, setExpandedCode] = useState<string | null>(null);

  // Per-role permission editing state: code → Set of selected permissions
  const [permEdits, setPermEdits] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [roleMessages, setRoleMessages] = useState<Record<string, { type: 'ok' | 'err'; text: string }>>({});

  const allPermissions = buildPermissionSet(roles);

  useEffect(() => {
    apiFetch<{ items: RoleCatalogItem[] }>('/roles')
      .then((res) => {
        setRoles(res.items);
        // Initialize permission edit state from loaded data
        const edits: Record<string, string[]> = {};
        for (const role of res.items) {
          edits[role.code] = [...role.permissions];
        }
        setPermEdits(edits);
      })
      .catch((err: unknown) => {
        setGlobalMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load roles.' });
      })
      .finally(() => setLoading(false));
  }, []);

  function toggleExpand(code: string) {
    setExpandedCode((prev) => {
      const isCollapsing = prev === code;
      if (isCollapsing) {
        setRoleMessages((msgs) => { const next = { ...msgs }; delete next[code]; return next; });
      }
      return isCollapsing ? null : code;
    });
  }

  function togglePermission(roleCode: string, permission: string) {
    setPermEdits((prev) => {
      const current = prev[roleCode] ?? [];
      const updated = current.includes(permission)
        ? current.filter((p) => p !== permission)
        : [...current, permission];
      return { ...prev, [roleCode]: updated };
    });
  }

  async function handleSavePermissions(roleCode: string) {
    setSaving(roleCode);
    setRoleMessages((prev) => { const next = { ...prev }; delete next[roleCode]; return next; });
    try {
      const updated = await apiFetch<RoleCatalogItem>(`/roles/${roleCode}/permissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permissions: permEdits[roleCode] ?? [] }),
      });
      setRoles((prev) => prev.map((r) => (r.code === roleCode ? updated : r)));
      setPermEdits((prev) => ({ ...prev, [roleCode]: [...updated.permissions] }));
      setRoleMessages((prev) => ({ ...prev, [roleCode]: { type: 'ok', text: 'Permissions saved.' } }));
    } catch (err: unknown) {
      setRoleMessages((prev) => ({
        ...prev,
        [roleCode]: { type: 'err', text: err instanceof Error ? err.message : 'Failed to save permissions.' },
      }));
    } finally {
      setSaving(null);
    }
  }

  function resetPermissions(role: RoleCatalogItem) {
    setPermEdits((prev) => ({ ...prev, [role.code]: [...role.permissions] }));
    setRoleMessages((prev) => { const next = { ...prev }; delete next[role.code]; return next; });
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-4xl gap-6">

        {/* Header */}
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Roles</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Roles &amp; permissions</h1>
            <p className="mt-1 text-sm text-text-3">
              View role definitions and manage permissions for custom roles.
            </p>
          </div>
          <Link
            href="/app"
            className="w-fit rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
          >
            Back
          </Link>
        </header>

        {/* Global message */}
        {globalMessage && (
          <div
            className={`rounded-lg border px-5 py-3 text-sm font-medium ${
              globalMessage.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {globalMessage.text}
          </div>
        )}

        {/* Roles list */}
        <article className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">All roles</p>

          {loading ? (
            <p className="mt-6 text-sm text-text-3">Loading roles…</p>
          ) : roles.length === 0 ? (
            <p className="mt-6 text-sm text-text-3">No roles found.</p>
          ) : (
            <div className="mt-4 grid gap-3">
              {roles.map((role) => {
                const isExpanded = expandedCode === role.code;
                const currentPerms = permEdits[role.code] ?? role.permissions;
                const roleMsg = roleMessages[role.code];

                return (
                  <div key={role.code} className="card-surface rounded-lg border overflow-hidden">
                    {/* Role header row */}
                    <button
                      type="button"
                      onClick={() => toggleExpand(role.code)}
                      className="flex w-full items-center justify-between px-5 py-4 text-start transition hover:bg-surface-2"
                    >
                      <div className="flex flex-1 flex-wrap items-center gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-text-1">{role.displayName}</span>
                            {role.isSystem && (
                              <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-text-3">
                                System
                              </span>
                            )}
                          </div>
                          {role.description && (
                            <p className="mt-0.5 text-sm text-text-3">{role.description}</p>
                          )}
                        </div>
                      </div>
                      <div className="ms-4 flex shrink-0 items-center gap-4 text-xs text-text-3">
                        <span>{role.permissions.length} permissions</span>
                        <span>{role.assignedUsersCount} users</span>
                        <span className="text-text-3 transition" style={{ transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)', display: 'inline-block' }}>
                          ▾
                        </span>
                      </div>
                    </button>

                    {/* Expanded permissions panel */}
                    {isExpanded && (
                      <div className="border-t border-border-1 px-5 pb-5 pt-4">
                        {role.isSystem ? (
                          <>
                            <p className="mb-3 text-xs font-medium uppercase tracking-wide text-text-3">
                              Permissions (read-only — system role)
                            </p>
                            {role.permissions.length === 0 ? (
                              <p className="text-sm text-text-3">No permissions assigned.</p>
                            ) : (
                              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                {role.permissions.map((p) => (
                                  <div
                                    key={p}
                                    className="rounded-lg border border-border-1 bg-surface-2 px-3 py-2 font-mono text-xs text-text-2"
                                  >
                                    {p}
                                  </div>
                                ))}
                              </div>
                            )}
                          </>
                        ) : (
                          <>
                            <p className="mb-3 text-xs font-medium uppercase tracking-wide text-text-3">
                              Permissions
                            </p>
                            {allPermissions.length === 0 ? (
                              <p className="text-sm text-text-3">No permissions available.</p>
                            ) : (
                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                {allPermissions.map((p) => (
                                  <label
                                    key={p}
                                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border-1 bg-surface-2 px-3 py-2 transition hover:border-text-3"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={currentPerms.includes(p)}
                                      onChange={() => togglePermission(role.code, p)}
                                      className="h-4 w-4 rounded border-border-1 accent-slate-950"
                                    />
                                    <span className="font-mono text-xs text-text-2">{p}</span>
                                  </label>
                                ))}
                              </div>
                            )}

                            {roleMsg && (
                              <div
                                className={`mt-4 rounded-lg border px-4 py-2.5 text-sm ${
                                  roleMsg.type === 'ok'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                    : 'border-red-200 bg-red-50 text-red-700'
                                }`}
                              >
                                {roleMsg.text}
                              </div>
                            )}

                            <div className="mt-4 flex flex-wrap gap-3">
                              <button
                                type="button"
                                disabled={saving === role.code}
                                onClick={() => handleSavePermissions(role.code)}
                                className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
                              >
                                {saving === role.code ? 'Saving…' : 'Save permissions'}
                              </button>
                              <button
                                type="button"
                                onClick={() => resetPermissions(role)}
                                className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
                              >
                                Reset
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </article>

      </section>
    </main>
  );
}
