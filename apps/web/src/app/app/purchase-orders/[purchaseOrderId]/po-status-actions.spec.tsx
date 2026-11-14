/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PurchaseOrderWorkspace } from '@/lib/domain';
import {
  PoStatusActions,
  PURCHASE_ORDER_COMMITMENT_COPY,
} from './po-status-actions';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const purchaseOrder: PurchaseOrderWorkspace['purchaseOrder'] = {
  id: '11111111-1111-4111-8111-111111111111',
  poNo: 'PO-2026-0042',
  status: 'sent',
  supplierCompanyId: '22222222-2222-4222-8222-222222222222',
  supplierCompanyName: 'Supplier',
  responsibleUser: 'Buyer',
  linkedOrderNo: 'SO-2026-0042',
  totalAmount: 'USD 100.00',
  etaDate: '2026-08-01',
  supplierConfirmedAt: null,
  expectedShipDate: null,
  currencyCode: 'USD',
  revision: 1,
  sentAt: '2026-07-14T10:00:00.000Z',
  supplierException: null,
  paymentTerms: 'Net 30',
  incoterm: 'EXW',
  nextAction: 'Await supplier confirmation.',
};

const lines: PurchaseOrderWorkspace['lines'] = [
  {
    id: '33333333-3333-4333-8333-333333333333',
    requestedText: 'Tool holder',
    productName: 'Tool holder',
    quantity: 2,
    confirmedQty: 0,
    receivedQty: 0,
    uom: 'pcs',
    unitCost: 'USD 50.00',
    lineTotal: 'USD 100.00',
    freightCost: null,
    customsCost: null,
    brokerFee: null,
    otherCost: null,
    landedCostPerUnit: null,
    moq: null,
    moqWarning: null,
    alternativeProductName: null,
    isSubstitution: false,
  },
];

describe('purchase-order commitment actions', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'renders localized evidence actions in %s',
    (locale) => {
      const copy = PURCHASE_ORDER_COMMITMENT_COPY[locale];
      const { container } = render(
        <PoStatusActions
          purchaseOrder={purchaseOrder}
          lines={lines}
          actions={{
            canSend: false,
            canAmend: true,
            canConfirm: true,
            canRecordNonResponse: true,
            canCancel: true,
          }}
          communications={[]}
          payableIntent={null}
          controlledWork={{
            id: 'task-id',
            taskNo: 'TASK-042',
            status: 'waiting',
            nextAction: 'Await supplier confirmation',
            exceptionReason: null,
          }}
          locale={locale}
          canAct
        />,
      );

      expect(container.textContent).toContain(copy.heading);
      for (const name of [copy.confirm, copy.exception, copy.amend, copy.cancel]) {
        expect(screen.getByRole('button', { name })).toBeTruthy();
      }
      expect(container.innerHTML).not.toContain('Change status');
      expect(container.innerHTML).not.toContain('/status');
    },
  );

  it('hides mutation controls for a read-only user but keeps evidence visible', () => {
    const copy = PURCHASE_ORDER_COMMITMENT_COPY.en;
    const { container } = render(
      <PoStatusActions
        purchaseOrder={purchaseOrder}
        lines={lines}
        actions={{
          canSend: false,
          canAmend: true,
          canConfirm: true,
          canRecordNonResponse: true,
          canCancel: true,
        }}
        communications={[
          {
            id: 'communication-id',
            kind: 'sent',
            channel: 'email',
            direction: 'outbound',
            counterparty: 'supplier@example.test',
            occurredAt: '2026-07-14T10:00:00.000Z',
            externalRef: 'message-42',
            note: 'Sent from the buyer mailbox.',
          },
        ]}
        payableIntent={null}
        controlledWork={null}
        locale="en"
        canAct={false}
      />,
    );

    expect(container.textContent).toContain(copy.readOnly);
    expect(container.textContent).toContain('message-42');
    expect(screen.queryByRole('button', { name: copy.confirm })).toBeNull();
  });

  it('explains the confirmed cancellation and retries the same request after a lost response', async () => {
    const previousFetch = global.fetch;
    const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    const previousLocation = Object.getOwnPropertyDescriptor(window, 'location')!;
    const fetchMock = jest.fn()
      .mockRejectedValueOnce(new TypeError('Connection lost'))
      .mockResolvedValueOnce({ ok: true });
    const randomUUID = jest.fn()
      .mockReturnValueOnce('dd41656a-cab6-4b12-8f26-5539220454dd')
      .mockReturnValueOnce('ce6e0230-58b2-467a-85e6-d2c79f407f53');
    const reload = jest.fn();
    global.fetch = fetchMock;
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { randomUUID },
    });
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    });
    mockRefresh.mockClear();

    try {
      render(
        <PoStatusActions
          purchaseOrder={{ ...purchaseOrder, status: 'confirmed_by_supplier', revision: 7 }}
          lines={lines}
          actions={{ canSend: false, canAmend: false, canConfirm: false, canRecordNonResponse: false, canCancel: true }}
          communications={[]}
          payableIntent={{ id: 'payable-id', status: 'current', amount: '100.00', currencyCode: 'USD', dueDate: '2026-08-14' }}
          controlledWork={null}
          locale="en"
          canAct
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel PO' }));
      expect(screen.getByText('Cancelling releases the outstanding supplier obligation. The original amount and cancellation reason stay in the history.')).toBeTruthy();
      const submit = screen.getByRole('button', { name: 'Confirm cancellation' });
      fireEvent.change(screen.getByLabelText('Cancellation reason'), { target: { value: '   ' } });
      fireEvent.click(submit);
      expect(fetchMock).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText('Cancellation reason'), { target: { value: 'Demand withdrawn' } });
      fireEvent.click(submit);
      expect((await screen.findByRole('alert')).textContent).toBe('Connection lost');
      expect(reload).not.toHaveBeenCalled();
      expect(mockRefresh).not.toHaveBeenCalled();
      fireEvent.click(submit);
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

      expect(mockRefresh).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [path, request] = fetchMock.mock.calls[0]!;
      expect(path).toBe(`/api/proxy/purchase-orders/${purchaseOrder.id}/cancel`);
      expect(request.method).toBe('POST');
      expect(JSON.parse(request.body)).toEqual({ expectedRevision: 7, reason: 'Demand withdrawn' });
      expect(request.headers['Idempotency-Key']).toBe('purchase-order-cancel:dd41656a-cab6-4b12-8f26-5539220454dd');
      expect(fetchMock.mock.calls[1]).toEqual(fetchMock.mock.calls[0]);
      expect(randomUUID).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: 'Confirm cancellation' })).toBeNull();
    } finally {
      global.fetch = previousFetch;
      Object.defineProperty(window, 'location', previousLocation);
      if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  it('shows an annulled payable as a cancellation on the order detail', () => {
    const { container } = render(
      <PoStatusActions
        purchaseOrder={{ ...purchaseOrder, status: 'cancelled' }}
        lines={lines}
        actions={{ canSend: false, canAmend: false, canConfirm: false, canRecordNonResponse: false, canCancel: false }}
        communications={[]}
        payableIntent={{ id: 'payable-id', status: 'cancelled', amount: '0.00', currencyCode: 'USD', dueDate: '2026-08-14' }}
        controlledWork={null}
        locale="en"
        canAct
      />,
    );

    expect(container.textContent).toContain('USD 0.00 · Obligation cancelled');
    expect(screen.queryByRole('button', { name: 'Cancel PO' })).toBeNull();
  });
});
