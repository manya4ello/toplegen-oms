'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LegalDocVersion, LegalAcceptanceStatus } from '@/lib/domain';

const DOC_LABELS: Record<string, string> = {
  terms:   'Terms of Service',
  privacy: 'Privacy Policy',
  dpa:     'Data Processing Agreement',
};

interface LegalAcceptanceBannerProps {
  token: string;
}

export function LegalAcceptanceBanner({ token }: LegalAcceptanceBannerProps) {
  const [mounted, setMounted]           = useState(false);
  const [pending, setPending]           = useState<string[]>([]);
  const [checked, setChecked]           = useState<Record<string, boolean>>({});
  const [loading, setLoading]           = useState(true);
  const [submitting, setSubmitting]     = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [dismissed, setDismissed]       = useState(false);

  useEffect(() => setMounted(true), []);

  // On mount, fetch current acceptance status from the API
  useEffect(() => {
    if (!token) return;

    async function fetchStatus() {
      try {
        const res = await fetch('/api/proxy/legal-documents/acceptance', {
          credentials: 'include',
          cache: 'no-store',
        });
        if (!res.ok) {
          // If endpoint not found or error, silently skip (non-fatal)
          setLoading(false);
          return;
        }
        const status = (await res.json()) as LegalAcceptanceStatus;
        const pendingDocs = (['terms', 'privacy', 'dpa'] as const).filter(
          (k) => status[k] === false,
        );
        setPending(pendingDocs);
        const initialChecked: Record<string, boolean> = {};
        pendingDocs.forEach((d) => { initialChecked[d] = false; });
        setChecked(initialChecked);
      } catch {
        // non-fatal — if fetch fails, skip banner
      } finally {
        setLoading(false);
      }
    }

    void fetchStatus();
  }, [token]);

  const allChecked = pending.length > 0 && pending.every((d) => checked[d]);

  async function handleAccept() {
    setSubmitting(true);
    setError(null);
    try {
      for (const docType of pending) {
        // 1. Get current version id
        const verRes = await fetch(`/api/proxy/legal-documents/current/${docType}`, {
          credentials: 'include',
          cache: 'no-store',
        });
        if (!verRes.ok) throw new Error(`Could not fetch ${DOC_LABELS[docType] ?? docType} version`);
        const ver = (await verRes.json()) as LegalDocVersion | null;
        if (!ver) throw new Error(`No active version found for ${DOC_LABELS[docType] ?? docType}`);

        // 2. Record acceptance
        const acceptRes = await fetch('/api/proxy/legal-documents/accept', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ versionId: ver.id }),
        });
        if (!acceptRes.ok) {
          const body = (await acceptRes.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? `Failed to record acceptance for ${DOC_LABELS[docType] ?? docType}`);
        }
      }
      setDismissed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  // Nothing to show
  if (!mounted || loading || pending.length === 0 || dismissed) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-banner-title"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
    >
      {/* Backdrop — non-dismissable */}
      <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" aria-hidden />

      {/* Card */}
      <div className="relative w-full max-w-md rounded-lg bg-white p-6 shadow-[0_24px_80px_rgba(15,23,42,0.22)]">
        {/* Icon */}
        <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-amber-100">
          <svg
            className="h-5 w-5 text-amber-600"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden
          >
            <path
              fillRule="evenodd"
              d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
              clipRule="evenodd"
            />
          </svg>
        </div>

        <h2
          id="legal-banner-title"
          className="text-base font-semibold text-slate-950"
        >
          Please review and accept our updated terms
        </h2>
        <p className="mt-1.5 text-sm leading-6 text-slate-500">
          Before you continue, please read and accept the following:
        </p>

        {/* Checkboxes */}
        <div className="mt-4 flex flex-col gap-3">
          {pending.map((docType) => (
            <label
              key={docType}
              className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3 py-2.5 hover:border-slate-300 hover:bg-slate-50 transition"
            >
              <input
                type="checkbox"
                checked={checked[docType] ?? false}
                onChange={(e) =>
                  setChecked((prev) => ({ ...prev, [docType]: e.target.checked }))
                }
                className="h-4 w-4 rounded border-slate-300 text-slate-950 accent-slate-950"
              />
              <span className="text-sm font-medium text-slate-700">
                {DOC_LABELS[docType] ?? docType}
              </span>
            </label>
          ))}
        </div>

        {/* Error */}
        {error && (
          <p className="mt-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">
            {error}
          </p>
        )}

        {/* Actions */}
        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={handleAccept}
            disabled={!allChecked || submitting}
            className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? 'Saving…' : 'I accept'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
