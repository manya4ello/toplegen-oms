'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { TaskCreateModal } from '../../my-tasks/task-create-modal';
import { CreateRfqButton } from '../../rfqs/create-rfq-button';
import { CreateQuotationButton } from '../../quotations/create-quotation-button';
import type { Dict } from '@/lib/i18n';

export function CompanyQuickActions({
  companyId,
  companyName,
  labels,
}: {
  companyId: string;
  companyName: string;
  labels: Dict['pages']['companyDetail'];
}) {
  const router = useRouter();
  const [taskOpen, setTaskOpen] = useState(false);

  return (
    <>
      <CreateRfqButton
        prefillCompanyId={companyId}
        prefillCompanyName={companyName}
        buttonLabel={labels.headerCreateRfq}
      />
      <CreateQuotationButton
        prefillCompanyId={companyId}
        prefillCompanyName={companyName}
        buttonLabel={labels.headerCreateQuotation}
      />
      <button
        onClick={() => setTaskOpen(true)}
        className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
      >
        {labels.headerCreateTask}
      </button>
      {taskOpen && (
        <TaskCreateModal
          prefill={{ companyId, companyName }}
          onClose={() => setTaskOpen(false)}
          onCreated={() => {
            setTaskOpen(false);
            router.refresh();
          }}
        />
      )}
    </>
  );
}
