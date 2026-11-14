/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { RfqIntakeLauncher } from './rfq-intake-form';
import { RFQ_INTAKE_COPY, ownedDraftEnvelope, rfqDraftStorageKey } from './rfq-intake-ui';

const push = jest.fn();
const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const user = userEvent.setup({ delay: null });
const copy = RFQ_INTAKE_COPY.en;
const owner = { tenantId: 'tenant-1', userId: 'user-1' };
const submissionId = 'submission-stays-stable';
const storedDraft = {
  submissionId,
  createdRfqId: null,
  pendingAttachmentNames: [],
  draft: {
    sourceNotes: 'Phone request: DHP486, 12 pcs', requesterCompanyId: 'company-1', requesterCompanyName: 'Customer',
    requesterContactId: 'contact-1', requesterContactName: 'Contact', responsibleUserId: 'user-1', responsibleUserName: 'Owner',
    responsibleRoleCode: 'sales_manager', nextAction: 'Confirm equivalence', targetResponseAt: '', incotermCode: '', incotermPlace: '',
    waitingPartyType: '', waitingPartyId: '', waitingPartyName: '', waitingReason: '',
    lines: [{ id: 'line-1', requestedText: 'DHP486', productId: '', quantity: '12', uom: 'pcs', targetPrice: '', requestedDueDate: '' }],
  },
};

describe('phone RFQ intake retry', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    window.localStorage.setItem(rfqDraftStorageKey(owner, 'phone', 'new'), JSON.stringify(ownedDraftEnvelope(owner, storedDraft)));
  });
  afterEach(() => {
    global.fetch = originalFetch;
    window.localStorage.clear();
    jest.clearAllMocks();
  });

  type Answer = (attempt: number) => Response | Promise<Response>;
  function server(onIntake: Answer, onUpload: Answer) {
    const keys = { intake: [] as string[], upload: [] as string[] };
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const key = (init?.headers as Record<string, string> | undefined)?.['Idempotency-Key'] ?? '';
      if (url === '/api/proxy/auth/me') return jsonResponse({ user: { id: owner.userId, tenantId: owner.tenantId } });
      if (url === '/api/proxy/rfqs/intake/phone') { keys.intake.push(key); return onIntake(keys.intake.length); }
      if (url === '/api/proxy/attachments/upload') { keys.upload.push(key); return onUpload(keys.upload.length); }
      if (url.includes('/companies?')) return jsonResponse({ items: [{ id: 'company-1', name: 'Customer' }] });
      if (url.endsWith('/companies/company-1/contacts')) return jsonResponse({ items: [{ id: 'contact-1', fullName: 'Contact' }] });
      if (url.endsWith('/tasks/assignees')) return jsonResponse({ items: [{ id: 'user-1', displayName: 'Owner' }] });
      return jsonResponse({ items: [] });
    }) as never;
    return keys;
  }
  async function openSavedDraft(attachment?: string) {
    render(<RfqIntakeLauncher mode="phone" />);
    await screen.findByRole('button', { name: copy.createControlled });
    const button = () => screen.getByRole('button', { name: copy.createControlled }) as HTMLButtonElement;
    // The button stays disabled while the draft is being saved, also after the RFQ id is stored.
    const submit = async () => { await waitFor(() => expect(button().disabled).toBe(false)); return button(); };
    await submit();
    // The required pickers show the saved choices once the reference lists have loaded.
    await waitFor(() => expect((screen.getByRole('combobox', { name: copy.company }) as HTMLInputElement).value).toBe('Customer'));
    if (attachment) await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(['bytes'], attachment));
    return submit;
  }
  const created = () => jsonResponse({ rfq: { id: 'rfq-1' } }, 201);

  it('resends a lost intake with the same key, says the response is missing, and opens the RFQ once answered', async () => {
    const keys = server((attempt) => { if (attempt === 1) throw new TypeError('connection lost after commit'); return created(); }, () => jsonResponse({}));
    const submit = await openSavedDraft();

    await user.click(await submit());
    expect(await screen.findByText(new RegExp(copy.responseMissing))).toBeTruthy();
    expect(push).not.toHaveBeenCalled();

    await user.click(await submit());
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/rfqs/rfq-1'));
    expect(keys.intake).toEqual([submissionId, submissionId]);
  });

  it('explains an attachment 403 and retries the file without creating another RFQ', async () => {
    const keys = server(created, (attempt) => (attempt === 1 ? jsonResponse({ message: 'Missing permission: rfq.write' }, 403) : jsonResponse({ id: 'file-1' }, 201)));
    const submit = await openSavedDraft('customer-order.xlsx');

    await user.click(await submit());
    expect(await screen.findByText(/rfq\.write/)).toBeTruthy();
    expect(push).not.toHaveBeenCalled();

    await user.click(await submit());
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/rfqs/rfq-1'));
    expect(keys.intake).toHaveLength(1);
    expect(keys.upload).toHaveLength(2);
  });

  it('resends a lost attachment with the same key, without resending the intake', async () => {
    const keys = server(created, (attempt) => { if (attempt === 1) throw new TypeError('connection lost after commit'); return jsonResponse({ id: 'file-1' }, 201); });
    const submit = await openSavedDraft('customer-order.xlsx');

    await user.click(await submit());
    expect(await screen.findByText(new RegExp(copy.responseMissing))).toBeTruthy();

    await user.click(await submit());
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/rfqs/rfq-1'));
    expect(keys.intake).toHaveLength(1);
    expect(keys.upload).toHaveLength(2);
    expect(keys.upload[0]).toBeTruthy();
    expect(keys.upload[1]).toBe(keys.upload[0]);
  });
});
