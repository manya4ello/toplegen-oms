'use client';

import Link from 'next/link';
import type { DraftCard } from '@/hooks/use-agent';

interface AgentDraftCardProps {
  card: DraftCard;
  lang: 'ru' | 'en' | 'he';
}

const CONFIRM_LABEL: Record<string, string> = {
  ru: 'Открыть форму →',
  en: 'Open Form →',
  he: 'פתח טופס ←',
};

const APPROVAL_LABEL: Record<string, string> = {
  ru: 'Требуется подтверждение руководителя',
  en: 'Manager approval required',
  he: 'נדרש אישור מנהל',
};

const AUDIT_NOTE: Record<string, string> = {
  ru: 'Действие будет записано в журнал',
  en: 'This action will be logged',
  he: 'פעולה זו תירשם',
};

export function AgentDraftCard({ card, lang }: AgentDraftCardProps) {
  const confirmLabel = CONFIRM_LABEL[lang] ?? CONFIRM_LABEL.en!;
  const auditNote = AUDIT_NOTE[lang] ?? AUDIT_NOTE.en!;

  if (card.riskLevel === 'read') return null;

  if (card.riskLevel === 'external' || card.approvalRequired) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800/50 dark:bg-amber-900/20">
        <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
          {APPROVAL_LABEL[lang] ?? APPROVAL_LABEL.en}
        </p>
        <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">{card.title}</p>
        <p className="text-xs text-slate-600 dark:text-slate-400">{card.description}</p>
        <p className="mt-2 text-[10px] text-slate-400">{auditNote}</p>
      </div>
    );
  }

  // draft level — confirm & open form
  return (
    <div className="rounded-lg border border-violet-200 bg-violet-50 p-3 dark:border-violet-800/50 dark:bg-violet-900/20">
      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{card.title}</p>
      <p className="text-xs text-slate-600 dark:text-slate-400">{card.description}</p>
      <div className="mt-2 flex items-center gap-3">
        {card.confirmUrl && (
          <Link
            href={card.confirmUrl}
            className="rounded-full bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-violet-700"
          >
            {confirmLabel}
          </Link>
        )}
        <p className="text-[10px] text-slate-400">{auditNote}</p>
      </div>
    </div>
  );
}
