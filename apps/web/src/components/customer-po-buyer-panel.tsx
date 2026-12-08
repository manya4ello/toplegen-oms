'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { SalesOrderListItem } from '@/lib/domain';
import { intakeCopy } from '@/lib/external-intake-copy';
import { object, objects } from '@/lib/external-intake';
import { requestIntake } from '@/lib/external-intake-request';
import { useLocale } from './providers';

const input =
  'mt-1 block w-full rounded-input border border-border-2 bg-surface px-3 py-2 text-text-1';
const button =
  'rounded-input border border-border-2 px-3 py-2 font-medium disabled:opacity-50';
export function CustomerPoBuyerPanel({ order }: { order: SalesOrderListItem }) {
  const { locale } = useLocale();
  const c = intakeCopy(locale);
  const router = useRouter();
  const buyer = order.poBuyer!;
  const [taxId, setTaxId] = useState(buyer.taxId ?? '');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File>();
  const [company, setCompany] = useState('');
  const [options, setOptions] = useState<{ id: string; displayName: string }[]>(
    [],
  );
  const [permissions, setPermissions] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const lock = useRef(false);
  const submission = useRef<{ signature: string; key: string } | null>(null);
  const evidence = useRef<{ file: File; key: string; id?: string } | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    void requestIntake('auth/me')
      .then((data) => {
        if (active)
          setPermissions(
            (object(object(data).user).permissions as string[]) ?? [],
          );
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const canBind =
    order.status === 'draft' &&
    ['sales_order.read', 'sales_order.manage', 'companies.read'].every((p) =>
      permissions.includes(p),
    );
  useEffect(() => {
    let active = true;
    setCompany('');
    setOptions([]);
    if (!canBind || !taxId.trim()) return;
    const timer = setTimeout(() => {
      void requestIntake(
        `companies?roles=customer&limit=200&q=${encodeURIComponent(taxId.trim())}`,
      )
        .then((data) => {
          if (active)
            setOptions(
              objects(object(data).items)
                .filter(
                  (row) =>
                    row.isActive && String(row.taxId).trim() === taxId.trim(),
                )
                .map((row) => ({
                  id: String(row.id),
                  displayName: String(row.displayName),
                })),
            );
        })
        .catch(() => {
          if (active) setError(true);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [taxId, canBind]);

  async function resolve(mode: 'bind' | 'create') {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(false);
    try {
      const path = `sales-orders/${encodeURIComponent(order.id)}`;
      let proof = {};
      if (!buyer.taxId) {
        if (!file || !reason.trim() || !taxId.trim()) throw new Error();
        if (evidence.current?.file !== file)
          evidence.current = { file, key: crypto.randomUUID() };
        if (!evidence.current.id) {
          const data = new FormData();
          data.set('file', file);
          const result = object(
            await requestIntake(`${path}/customer-evidence`, {
              method: 'POST',
              headers: { 'Idempotency-Key': evidence.current.key },
              body: data,
            }),
          );
          if (typeof result.id !== 'string') throw new Error();
          evidence.current.id = result.id;
        }
        proof = {
          supportingAttachmentId: evidence.current.id,
          confirmedTaxId: taxId.trim(),
          reason: reason.trim(),
        };
      }
      const body = JSON.stringify({
        mode,
        ...(mode === 'bind' ? { companyId: company } : {}),
        ...proof,
      });
      if (submission.current?.signature !== body)
        submission.current = { signature: body, key: crypto.randomUUID() };
      await requestIntake(`${path}/customer-resolution`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': submission.current.key,
        },
        body,
      });
      router.refresh();
    } catch {
      setError(true);
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const ready =
    !!taxId.trim() && (!!buyer.taxId || (!!file && !!reason.trim()));
  return (
    <section
      className="card-surface space-y-3 rounded-lg border p-5 text-sm"
      data-testid="po-buyer-resolution"
    >
      <h2 className="text-lg font-semibold">{c('unboundBuyer')}</h2>
      <p>
        <bdi>{buyer.name}</bdi>
        {buyer.taxId && (
          <>
            {' '}
            · <bdi>{buyer.taxId}</bdi>
          </>
        )}
      </p>
      <p className="text-text-2">{c('buyerInstruction')}</p>
      {canBind && (
        <fieldset
          disabled={pending}
          className="grid max-w-3xl gap-3 sm:grid-cols-2"
        >
          {!buyer.taxId && (
            <>
              <label>
                {c('buyerEvidence')}
                <input
                  type="file"
                  data-testid="buyer-evidence-file"
                  className={input}
                  onChange={(e) => setFile(e.target.files?.[0])}
                />
              </label>
              <label>
                {c('buyerEvidenceTax')}
                <input
                  data-testid="buyer-tax-id"
                  className={input}
                  value={taxId}
                  onChange={(e) => setTaxId(e.target.value)}
                />
              </label>
              <label className="sm:col-span-2">
                {c('buyerReason')}
                <textarea
                  data-testid="buyer-reason"
                  className={input}
                  maxLength={2000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </>
          )}
          <label className="sm:col-span-2">
            {c('buyerMatch')}
            <select
              className={input}
              data-testid="buyer-company"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
            >
              <option value="">
                {c(options.length ? 'choose' : 'noBuyerMatch')}
              </option>
              {options.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.displayName}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button
              className={button}
              data-testid="buyer-bind"
              disabled={!ready || !company}
              onClick={() => void resolve('bind')}
            >
              {c('buyerBind')}
            </button>
            {permissions.includes('companies.write') && (
              <button
                className={button}
                data-testid="buyer-create"
                disabled={!ready || options.length > 0}
                onClick={() => void resolve('create')}
              >
                {c('buyerCreate')}
              </button>
            )}
          </div>
        </fieldset>
      )}
      {error && <p role="alert">{c('buyerConflict')}</p>}
    </section>
  );
}
