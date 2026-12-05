/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { apiFetch } from '@/lib/api';
import { AgreementHistory, AgreementForm, ShipmentQualityForms } from './delivery-quality-forms';
import type { AgreementWorkspace, ShipmentQuality } from '@/lib/delivery-quality';
import { installBrowserShims } from '@/test-support/dom-shims.test';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/api', () => ({ apiFetch: jest.fn(), ApiError: class extends Error {} }));
beforeAll(installBrowserShims);
beforeEach(() => sessionStorage.clear());

const agreement: AgreementWorkspace = {
  versions: [],
  factsHash: 'displayed-version',
  facts: {
    customer: 'Sample buyer',
    currency: 'USD',
    paymentTerms: 'Net 30',
    incoterm: 'DAP',
    reference: 'PO 1',
    quotationRevision: null,
    lines: [
      {
        id: 'line',
        productName: 'Sample',
        requestedText: 'Seal A',
        productId: 'SKU-A',
        uom: 'pcs',
        quantity: '2',
        unitPrice: 'USD 2',
      },
    ],
  },
};
const shipment: ShipmentQuality = {
  revision: 1,
  loads: [
    {
      id: 'load',
      orderLineId: 'line',
      uom: 'pcs',
      quantity: '2',
      moved: '0',
      loadFactsHash: 'version',
      onHold: false,
      batchNumber: 'LOT-17',
      serialNumber: null,
      criteria: 'Inspect the seal',
    },
  ],
  events: [{ id: 'event', loadId: 'load', quantity: '1', remaining: '1' }],
  releases: [],
  proofs: [],
};

it('retains operator evidence and requires a fresh review after the displayed order changes', () => {
  const props = { scope: 'company/user', locale: 'en' as const, orderId: 'order', agreement };
  const view = render(<AgreementForm {...props} />);
  fireEvent.click(screen.getByText('Record or revise agreement', { selector: 'summary' }));
  const source = screen.getByLabelText('Agreement reference');
  fireEvent.change(source, { target: { value: 'Customer document, line 1' } });
  const revised = {
    ...agreement,
    factsHash: 'new-version',
    facts: {
      ...agreement.facts,
      lines: [{ ...agreement.facts.lines[0], productId: 'SKU-B', quantity: '3' }],
    },
  };
  view.rerender(<AgreementForm {...props} agreement={revised} />);
  expect(screen.getByDisplayValue('Customer document, line 1')).toBeTruthy();
  expect(screen.getByText(/SKU-B/).textContent).toContain('3 pcs');
  expect(
    (screen.getByRole('button', { name: 'Record or revise agreement' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole('button', { name: 'I reviewed the updated order terms and customer agreement' }),
  );
  expect(
    (screen.getByRole('button', { name: 'Record or revise agreement' }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

it('shows the physical identity and offers only operations available for this shipment and current role', () => {
  const props = {
    scope: 'company/user',
    locale: 'en' as const,
    shipmentId: 'shipment',
    names: { load: 'Load 1' },
    data: shipment,
    canAuthorize: false,
    canProve: true,
  };
  const view = render(<ShipmentQualityForms {...props} />);
  expect(screen.getByText('Load 1 · LOT-17')).toBeTruthy();
  expect(screen.queryByText(/Authorize release/)).toBeNull();
  expect(screen.getByText(/Record proof of delivery/, { selector: 'summary' }).textContent).toContain(
    '1 pcs',
  );
  view.rerender(<ShipmentQualityForms {...props} canAuthorize canProve={false} />);
  expect(screen.getByText(/Authorize release/, { selector: 'summary' })).toBeTruthy();
  expect(screen.queryByText(/Record proof of delivery/)).toBeNull();
  const held = { ...shipment, loads: [{ ...shipment.loads[0], onHold: true }] };
  view.rerender(<ShipmentQualityForms {...props} canAuthorize data={held} />);
  expect(screen.queryByText(/Authorize release/)).toBeNull();
});

it('shows a confirmed revision immediately, even with a stale route refresh', async () => {
  const props = { scope: 'company/user', locale: 'en' as const, orderId: 'order', agreement };
  const version = {
    id: 'agreement-1', revision: 1, agreedOn: '2026-11-30', dueDate: null, timeZone: null,
    source: 'Customer confirmation A', reason: '', actorName: 'Sales',
    recordedAt: '2026-12-01T08:00:00Z', linesJson: [],
  };
  jest.mocked(apiFetch).mockResolvedValueOnce(version);
  const view = render(<AgreementHistory {...props} />);
  expect(screen.getByText('No agreement recorded')).toBeTruthy();
  fireEvent.click(screen.getByText('Record or revise agreement', { selector: 'summary' }));
  fireEvent.change(screen.getByLabelText('Agreement reference'), { target: { value: version.source } });
  fireEvent.submit(screen.getByRole('button', { name: 'Record or revise agreement' }).closest('form')!);
  expect(await screen.findByText(/Customer confirmation A ·/)).toBeTruthy();
  view.rerender(<AgreementHistory {...props} agreement={{ ...agreement }} />);
  expect(screen.queryByText('No agreement recorded')).toBeNull();
  expect((screen.getByRole('button', { name: 'Record or revise agreement' }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<AgreementHistory {...props} agreement={{ ...agreement, versions: [version] }} />);
  expect(screen.getAllByText(/Customer confirmation A ·/)).toHaveLength(1);
});
