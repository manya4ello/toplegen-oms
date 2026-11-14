import { renderToStaticMarkup } from 'react-dom/server';
import { dict, getDir } from '@/lib/i18n';
import type { QuotationApprovalContext } from '@/lib/domain';
import { localizedApprovalError, QuotationActions } from './quotation-actions';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

const approval: QuotationApprovalContext = {
  revisionId: 'revision-2',
  revisionNo: 2,
  revisionSnapshotHash: 'hash-2',
  state: 'requested',
  requestedBy: {
    userId: 'sales-1',
    login: 'sales',
    displayName: 'Sales Manager',
  },
  requestedAt: '2026-07-14T08:00:00.000Z',
  reasonSnapshot: 'Thin margin',
  policySnapshot: {
    approvalRequired: true,
    approvalReason: 'Thin margin',
    currencyCode: 'USD',
    totalAmount: '1200.00',
    watchLinesCount: 0,
    thinLinesCount: 1,
  },
};

describe('QuotationActions approval UI', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'renders localized request-only sales controls in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.approval;
      const html = renderToStaticMarkup(
        <div dir={getDir(locale)}>
          <QuotationActions
            quotationId="quotation-1"
            quotationStatus="draft"
            currentRevisionSnapshotHash={'a'.repeat(64)}
            currentRevision={{
              revisionId: 'revision-2',
              revisionNo: 2,
              status: 'draft',
            }}
            approvalRequired
            approvalState="required"
            approval={null}
            user={{
              id: 'sales-1',
              roles: ['sales_manager'],
              permissions: ['quotation.manage'],
            }}
            locale={locale}
            copy={copy}
          />
        </div>,
      );

      expect(html).toContain(`dir="${getDir(locale)}"`);
      expect(html).toContain(copy.approvalHeading);
      expect(html).toContain(copy.requestApproval);
      expect(html).not.toContain(`>${copy.approve}</button>`);
      expect(html).not.toContain(`>${copy.reject}</button>`);
    },
  );

  it('renders server approval context and independent decision controls', () => {
    const copy = dict.en.pages.quotationDetail.approval;
    const html = renderToStaticMarkup(
      <QuotationActions
        quotationId="quotation-1"
        quotationStatus="pending_approval"
        currentRevisionSnapshotHash={'a'.repeat(64)}
        currentRevision={{
          revisionId: approval.revisionId,
          revisionNo: approval.revisionNo,
          status: 'pending_approval',
        }}
        approvalRequired
        approvalState="requested"
        approval={approval}
        user={{
          id: 'director-1',
          roles: ['director'],
          permissions: ['quotation.manage', 'quotation.approve'],
        }}
        locale="en"
        copy={copy}
      />,
    );

    expect(html).toContain(approval.requestedBy.displayName);
    expect(html).toContain(approval.reasonSnapshot);
    expect(html).toContain(`>${copy.approve}</button>`);
    expect(html).toContain(`>${copy.reject}</button>`);
    expect(html).toContain('R2');
  });

  it.each(['ru', 'he'] as const)(
    'formats snapshot total once without duplicating the currency in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.approval;
      const html = renderToStaticMarkup(
        <QuotationActions
          quotationId="quotation-1"
          quotationStatus="pending_approval"
          currentRevisionSnapshotHash={'a'.repeat(64)}
          currentRevision={{
            revisionId: approval.revisionId,
            revisionNo: approval.revisionNo,
            status: 'pending_approval',
          }}
          approvalRequired
          approvalState="requested"
          approval={{
            ...approval,
            policySnapshot: {
              ...approval.policySnapshot,
              totalAmount: 'USD 1200.00',
            },
          }}
          user={{
            id: 'director-1',
            roles: ['director'],
            permissions: ['quotation.approve'],
          }}
          locale={locale}
          copy={copy}
        />,
      );

      expect(html.match(/USD/g)).toHaveLength(1);
    },
  );

  it('explains why a requester with authority still cannot self-decide', () => {
    const copy = dict.en.pages.quotationDetail.approval;
    const html = renderToStaticMarkup(
      <QuotationActions
        quotationId="quotation-1"
        quotationStatus="pending_approval"
        currentRevisionSnapshotHash={'a'.repeat(64)}
        currentRevision={{
          revisionId: approval.revisionId,
          revisionNo: approval.revisionNo,
          status: 'pending_approval',
        }}
        approvalRequired
        approvalState="requested"
        approval={approval}
        user={{
          id: approval.requestedBy.userId,
          roles: ['director'],
          permissions: ['quotation.manage', 'quotation.approve'],
        }}
        locale="en"
        copy={copy}
      />,
    );

    expect(html).toContain(copy.selfDecisionBlocked);
    expect(html).toMatch(new RegExp(`disabled=""[^>]*>${copy.approve}</button>`));
  });

  it('exposes no legacy status-only send control', () => {
    const copy = dict.en.pages.quotationDetail.approval;
    const html = renderToStaticMarkup(
      <QuotationActions
        quotationId="quotation-1"
        quotationStatus="draft"
        currentRevisionSnapshotHash={'a'.repeat(64)}
        currentRevision={{
          revisionId: 'revision-2',
          revisionNo: 2,
          status: 'draft',
        }}
        approvalRequired={false}
        approvalState="not required"
        approval={null}
        user={{
          id: 'sales-1',
          roles: ['sales_manager'],
          permissions: ['quotation.manage'],
        }}
        locale="en"
        copy={copy}
      />,
    );

    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).not.toContain('Send quotation');
    expect(html).not.toContain('/send');
  });
});

describe('quotation approval localized errors', () => {
  it.each(['ru', 'he'] as const)(
    'never leaks backend English for known approval failures in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.approval;
      expect(
        localizedApprovalError(
          {
            code: 'QUOTATION_APPROVAL_STALE_SNAPSHOT',
            message: 'Revision content changed on the server',
          },
          409,
          'request',
          locale,
          copy,
        ),
      ).toBe(copy.staleDecisionBlocked);
      expect(
        localizedApprovalError(
          { code: 'IDEMPOTENCY_CONFLICT', message: 'Key conflict' },
          409,
          'request',
          locale,
          copy,
        ),
      ).toBe(copy.operationConflict);
      expect(
        localizedApprovalError(
          { message: 'Requester cannot decide their own quotation' },
          403,
          'approve',
          locale,
          copy,
        ),
      ).toBe(copy.selfDecisionBlocked);
    },
  );

  it('uses only a safe raw fallback for unknown English errors', () => {
    const copy = dict.en.pages.quotationDetail.approval;
    expect(
      localizedApprovalError(
        { message: 'Upstream maintenance window' },
        503,
        'request',
        'en',
        copy,
      ),
    ).toBe('Upstream maintenance window');
    expect(
      localizedApprovalError(
        { message: '<script>alert(1)</script>' },
        503,
        'request',
        'en',
        copy,
      ),
    ).toBe(copy.actionFailed);
  });
});
