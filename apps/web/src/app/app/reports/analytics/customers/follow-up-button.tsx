'use client';
import { useState, useRef } from 'react';
export function FollowUpButton({
  id,
  name,
  assigneeId,
  role,
  locale,
}: {
  id: string;
  name: string;
  assigneeId: string;
  role: string;
  locale: string;
}) {
  const [state, setState] = useState('idle'),
    locked = useRef(false);
  const t = (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
  async function create() {
    if (locked.current) return;
    locked.current = true;
    setState('pending');
    try {
      const title =
        t('Связаться с клиентом', 'Contact customer', 'יצירת קשר עם לקוח') +
        ' · ' +
        name;
      const response = await fetch('/api/proxy/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          companyId: id,
          companyName: name,
          assigneeId,
          responsibleRoleCode: role,
          nextAction: t(
            'Уточнить планы следующей закупки',
            'Ask about the next purchase',
            'בירור מועד הרכישה הבאה',
          ),
        }),
      });
      if (!response.ok) throw Error();
      setState('done');
    } catch {
      setState('error');
      locked.current = false;
    }
  }
  return (
    <span>
      <button
        className="text-accent"
        disabled={state === 'pending' || state === 'done'}
        onClick={create}
      >
        {state === 'done'
          ? t('Задача создана', 'Task created', 'המשימה נוצרה')
          : t('Поставить задачу', 'Create task', 'יצירת משימה')}
      </button>
      {state === 'error' && (
        <span role="alert">
          {t('Ошибка создания', 'Creation failed', 'יצירת המשימה נכשלה')}
        </span>
      )}
    </span>
  );
}
