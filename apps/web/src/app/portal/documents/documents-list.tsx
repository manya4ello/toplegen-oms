'use client';

import type { PortalDocument } from '@/lib/domain';
import { Icon, type IconName } from '@/components/icon';
import { useLocale } from '@/components/providers';
import { useState } from 'react';
import { Button } from '@/components/button';

const TYPE_LABELS_BASE: Record<string, { en: string; ru: string; he: string }> = {
  quotation: { en: 'Quotation', ru: 'Котировка', he: 'הצעת מחיר' },
  invoice: { en: 'Invoice', ru: 'Счёт', he: 'חשבונית' },
  specification: { en: 'Specification', ru: 'Спецификация', he: 'מפרט' },
  packing_list: { en: 'Packing list', ru: 'Упаковочный лист', he: 'רשימת אריזה' },
  tax_invoice: { en: 'Tax invoice', ru: 'Налоговый счёт', he: 'חשבונית מס' },
  receipt: { en: 'Receipt', ru: 'Квитанция', he: 'קבלה' },
  tax_invoice_receipt: { en: 'Tax invoice receipt', ru: 'Налоговый счёт-квитанция', he: 'חשבונית מס קבלה' },
};

const STATUS_TONES: Record<string, 'neutral' | 'info' | 'success' | 'attention'> = {
  draft: 'neutral',
  issued: 'info',
  received: 'success',
};

export function DocumentsList({ items }: { items: PortalDocument[] }) {
  const { locale } = useLocale();
  const [pending, setPending] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const downloadText = { en: { download: 'Download PDF', busy: 'Downloading…', checked: 'Availability is checked when downloading.', unavailable: 'Download unavailable', failed: 'Could not download this document. Try again.' }, ru: { download: 'Скачать PDF', busy: 'Загрузка…', checked: 'Доступность проверяется при скачивании.', unavailable: 'Скачивание недоступно', failed: 'Не удалось скачать документ. Повторите попытку.' }, he: { download: 'הורדת PDF', busy: 'מוריד…', checked: 'הזמינות נבדקת בעת ההורדה.', unavailable: 'ההורדה אינה זמינה', failed: 'לא ניתן להוריד את המסמך. נסו שוב.' } }[locale];
  async function download(document: PortalDocument) {
    const key = `${document.source}:${document.id}`;
    setPending(key); setErrorKey(null);
    try {
      const response = await fetch(`/api/portal/documents/${document.source}/${encodeURIComponent(document.id)}/download`, { signal: AbortSignal.timeout(30000) });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/pdf')) throw new Error('Unavailable');
      const url = URL.createObjectURL(await response.blob());
      const anchor = window.document.createElement('a'); anchor.href = url; anchor.download = 'document.pdf';
      window.document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setErrorKey(key); } finally { setPending(null); }
  }

  const labels = {
    breadcrumb: { en: 'Documents', ru: 'Документы', he: 'מסמכים' }[locale],
    title: { en: 'Documents', ru: 'Документы', he: 'מסמכים' }[locale],
    subtitle: {
      en: 'Quotations, invoices, packing lists and specifications you have access to.',
      ru: 'Котировки, счета, упаковочные листы и спецификации.',
      he: 'הצעות, חשבוניות, רשימות אריזה ומפרטים.',
    }[locale],
    empty: { en: 'No documents available.', ru: 'Документов нет.', he: 'אין מסמכים.' }[locale],
    updated: { en: 'Updated', ru: 'Обновлён', he: 'עודכן' }[locale],
  };

  // Group by documentType
  const grouped = items.reduce<Record<string, PortalDocument[]>>((acc, doc) => {
    const key = doc.documentType;
    (acc[key] ??= []).push(doc);
    return acc;
  }, {});
  const types = Object.keys(grouped).sort();

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      <div style={{ padding: '20px clamp(16px, 4vw, 28px) 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6 }}>
          {labels.breadcrumb}
        </div>
        <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>
          {labels.title}
        </h1>
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 4 }}>{labels.subtitle}</div>
      </div>

      <div style={{ padding: '14px clamp(16px, 4vw, 28px) 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {items.length === 0 ? (
          <div
            style={{
              padding: '40px 24px',
              textAlign: 'center',
              border: '1px dashed var(--border-2)',
              borderRadius: 12,
              background: 'var(--bg-surface)',
            }}
          >
            <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>{labels.empty}</p>
          </div>
        ) : (
          types.map((type) => (
            <div key={type}>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--text-3)',
                  textTransform: 'uppercase',
                  letterSpacing: 0.5,
                  fontWeight: 600,
                  marginBottom: 8,
                  paddingInlineStart: 4,
                }}
              >
                {(TYPE_LABELS_BASE[type] ?? { en: type, ru: type, he: type })[locale]}{' '}
                <span style={{ color: 'var(--text-4)' }}>({grouped[type]?.length})</span>
              </div>
              <div
                style={{
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-1)',
                  borderRadius: 8,
                  overflow: 'hidden',
                }}
              >
                {grouped[type]?.map((d, i, arr) => {
                  const tone = STATUS_TONES[d.status] ?? 'neutral';
                  return (
                    <div
                      key={`${d.source}:${d.id}`}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 12,
                        padding: '12px 16px',
                        borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                      }}
                    >
                      <Icon
                        name={iconForType(d.documentType)}
                        size={16}
                        style={{ color: 'var(--text-3)' }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: 'var(--text-1)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {d.title || d.documentType}
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                          {[d.documentNo, `${labels.updated} ${new Date(d.sourceUpdatedAt).toLocaleDateString(locale)}`].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: 99,
                          background: `var(--tone-${tone}-bg)`,
                          color: `var(--tone-${tone}-fg)`,
                          border: `1px solid var(--tone-${tone}-bd)`,
                          fontSize: 11,
                          fontWeight: 500,
                          textTransform: 'capitalize',
                        }}
                      >
                        {d.status}
                      </span>
                      <div style={{ flexBasis: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {d.downloadState === 'check_on_download' ? <Button size="sm" disabled={pending !== null} onClick={() => void download(d)}>{pending === `${d.source}:${d.id}` ? downloadText.busy : downloadText.download}</Button> : <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{downloadText.unavailable}</span>}
                        {d.downloadState === 'check_on_download' && <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{downloadText.checked}</span>}
                        {errorKey === `${d.source}:${d.id}` && <span role="alert" style={{ fontSize: 12, color: 'var(--text-1)' }}>{downloadText.failed}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function iconForType(type: string): IconName {
  if (type === 'invoice') return 'invoice';
  return 'doc';
}

