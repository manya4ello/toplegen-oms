'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

interface HandoffItem {
  id: string;
  entityType: 'rfq' | 'quotation' | 'sales_order' | 'supplier_inquiry' | 'purchase_order' | 'task' | 'claim';
  entityId: string;
  entityLabel: string | null;
  fromUserName: string;
  toUserName: string;
  createdAt: string;
  dueAt: string;
  isOverdue: boolean;
}

interface HandoffWorkspace {
  items: HandoffItem[];
  totalPending: number;
  totalOverdue: number;
}

const ENTITY_HREF: Record<HandoffItem['entityType'], (id: string) => string> = {
  rfq: (id) => `/app/rfqs/${id}`,
  quotation: (id) => `/app/quotations/${id}`,
  sales_order: (id) => `/app/sales-orders/${id}`,
  supplier_inquiry: (id) => `/app/procurement/inquiries/${id}`,
  purchase_order: (id) => `/app/purchase-orders/${id}`,
  task: () => `/app/my-tasks`,
  claim: (id) => `/app/claims/${id}`,
};

const ENTITY_LABEL_RU: Record<HandoffItem['entityType'], string> = {
  rfq: 'Запрос клиента',
  quotation: 'Коммерческое предложение',
  sales_order: 'Заказ продажи',
  supplier_inquiry: 'Запрос поставщику',
  purchase_order: 'Закупочный заказ',
  task: 'Задача',
  claim: 'Претензия',
};

function formatRelative(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'только что';
  if (mins < 60) return `${mins} мин назад`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ч назад`;
  const days = Math.floor(hrs / 24);
  return `${days} д назад`;
}

export function PendingHandoffsCard() {
  const router = useRouter();
  const [workspace, setWorkspace] = useState<HandoffWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/proxy/handoffs/pending', { credentials: 'include' });
      if (!res.ok) {
        if (res.status === 403 || res.status === 404) {
          setWorkspace({ items: [], totalPending: 0, totalOverdue: 0 });
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as HandoffWorkspace;
      setWorkspace(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAccept(id: string) {
    setAccepting(id);
    setError(null);
    try {
      const res = await fetch(`/api/proxy/handoffs/${id}/accept`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(data.message ?? `HTTP ${res.status}`);
      }
      await load();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось принять');
    } finally {
      setAccepting(null);
    }
  }

  if (loading) return null;
  if (!workspace || workspace.items.length === 0) return null;

  return (
    <article className="overflow-hidden rounded-lg border border-indigo-200 bg-indigo-50/50 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="flex items-center justify-between">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-indigo-600">Входящие передачи</p>
          <h2 className="mt-1 text-xl font-semibold tracking-[-0.03em] text-slate-950">
            Ожидают принятия ({workspace.totalPending}
            {workspace.totalOverdue > 0 && (
              <span className="ms-2 text-sm font-normal text-rose-600">
                · {workspace.totalOverdue} просрочено
              </span>
            )}
            )
          </h2>
        </div>
      </div>
      {error && (
        <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </p>
      )}
      <div className="mt-5 grid gap-2">
        {workspace.items.slice(0, 6).map((item) => (
          <div
            key={item.id}
            className={`rounded-lg border px-4 py-3 text-sm transition ${
              item.isOverdue
                ? 'border-rose-200 bg-rose-50'
                : 'border-slate-200 bg-white'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={ENTITY_HREF[item.entityType](item.entityId)}
                    className="font-semibold text-slate-900 hover:underline"
                  >
                    {item.entityLabel ?? ENTITY_LABEL_RU[item.entityType]}
                  </Link>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
                    {ENTITY_LABEL_RU[item.entityType]}
                  </span>
                  {item.isOverdue && (
                    <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-medium text-rose-700">
                      Просрочено
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  От {item.fromUserName || 'системы'} · {formatRelative(item.createdAt)}
                </p>
              </div>
              <button
                onClick={() => handleAccept(item.id)}
                disabled={accepting === item.id}
                className="shrink-0 rounded-full bg-slate-950 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {accepting === item.id ? 'Принимаю…' : 'Принять'}
              </button>
            </div>
          </div>
        ))}
        {workspace.items.length > 6 && (
          <p className="pt-2 text-center text-xs text-slate-500">
            и ещё {workspace.items.length - 6}
          </p>
        )}
      </div>
    </article>
  );
}
