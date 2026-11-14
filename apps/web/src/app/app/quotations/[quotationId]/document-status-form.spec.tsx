import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedDocumentSummary } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import {
  DocumentStatusForm,
  QuotationLegalStatusForm,
} from './document-status-form';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

const linkedDocument: LinkedDocumentSummary = {
  id: 'document-1',
  entityType: 'quotation',
  entityId: 'quotation-1',
  documentType: 'quotation',
  documentNo: 'DOC-1',
  title: 'Quotation document',
  status: 'draft',
  fileCount: 1,
  updatedAt: '2026-07-14T08:00:00.000Z',
};

function associatedLabels(html: string): string[] {
  return [...html.matchAll(/<label[^>]+for="([^"]+)"/g)].map(
    (match) => match[1]!,
  );
}

describe('quotation document status form accessibility', () => {
  it('gives every linked-document field an associated accessible label', () => {
    const copy = dict.en.pages.quotationDetail.documentStatus;
    const html = renderToStaticMarkup(
      <DocumentStatusForm document={linkedDocument} canEdit copy={copy} />,
    );
    const labelTargets = associatedLabels(html);

    expect(labelTargets).toHaveLength(3);
    labelTargets.forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain(copy.updateStatus);
    expect(html).toContain(copy.title);
    expect(html).toContain(copy.filesCount);
  });

  it('associates legal transition, accepter and method labels with controls', () => {
    const copy = dict.he.pages.quotationDetail.documentStatus;
    const html = renderToStaticMarkup(
      <QuotationLegalStatusForm
        quotationId="quotation-1"
        currentStatus={{ documentStatusLegal: 'sent' }}
        canEdit
        locale="he"
        copy={copy}
      />,
    );
    const labelTargets = associatedLabels(html);

    expect(labelTargets).toHaveLength(3);
    labelTargets.forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain(copy.moveTo);
    expect(html).toContain(copy.acceptedByField);
    expect(html).toContain(copy.acceptanceMethod);
  });
});
