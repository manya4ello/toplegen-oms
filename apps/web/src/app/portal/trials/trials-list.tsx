'use client';
import { useLocale } from '@/components/providers';
import type { PortalTrial } from '@/lib/domain';

export function TrialsList({ items }: { items: PortalTrial[] }) {
  const { locale } = useLocale();
  const labels = { en: { title: 'My trials', empty: 'No trials available.', issued: 'Issued', due: 'Due', noItems: 'No issued items.' },
    ru: { title: 'Мои испытания', empty: 'Испытаний пока нет.', issued: 'Выдано', due: 'Срок', noItems: 'Выданных позиций нет.' },
    he: { title: 'הניסויים שלי', empty: 'אין ניסויים זמינים.', issued: 'נמסר', due: 'מועד', noItems: 'אין פריטים שנמסרו.' } }[locale];
  const statuses: Record<string, { en: string; ru: string; he: string }> = {
    open: { en: 'Open', ru: 'Открыто', he: 'פתוח' }, awaiting_report: { en: 'Awaiting report', ru: 'Ожидается отчёт', he: 'ממתין לדוח' },
    successful: { en: 'Successful', ru: 'Успешно', he: 'הצליח' }, unsuccessful: { en: 'Unsuccessful', ru: 'Неуспешно', he: 'לא הצליח' },
    inconclusive: { en: 'Inconclusive', ru: 'Нет заключения', he: 'ללא מסקנה' }, converted: { en: 'Converted to order', ru: 'Создан заказ', he: 'הומר להזמנה' }, returned: { en: 'Returned', ru: 'Возвращено', he: 'הוחזר' },
  };
  return <section style={{ padding: '20px clamp(16px, 4vw, 28px)', color: 'var(--text-1)', maxWidth: 1100 }}>
    <h1 style={{ fontSize: 22 }}>{labels.title}</h1>
    {!items.length ? <p>{labels.empty}</p> : items.map(trial => <article key={trial.id} style={{ paddingBlock: 16, borderBottom: '1px solid var(--border-1)' }}>
      <h2 style={{ fontSize: 16, overflowWrap: 'anywhere' }}>{trial.caseNo}</h2><p>{statuses[trial.status]?.[locale] ?? trial.status}</p>
      <p>{labels.issued}: {new Date(trial.issuedAt).toLocaleDateString(locale)} · {labels.due}: {trial.dueAt ? new Date(trial.dueAt).toLocaleDateString(locale) : '—'}</p>
      {!trial.items.length ? <p>{labels.noItems}</p> : <ul style={{ paddingInlineStart: 24 }}>{trial.items.map(item => <li key={item.id} style={{ paddingBlock: 5, overflowWrap: 'anywhere' }}>{item.productName} — <bdi>{item.quantity} {item.uomCode}</bdi></li>)}</ul>}
    </article>)}
  </section>;
}
