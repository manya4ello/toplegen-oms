import { StreamableFile } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import {
  ServicePrincipalResponseInterceptor,
  scrubServicePrincipalResponse,
} from './service-principal-response';
import { OperationalApiController } from '../public-api/operational-api.controller';

function context(principalType?: string) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user: principalType ? { principalType } : undefined }) }),
  } as never;
}

describe('service account response scrubbing', () => {
  it('keeps only the root external statement literal false disclaimer, never native data or nested variants', () => {
    expect(scrubServicePrincipalResponse({ externalStatement: { nativeLedgerCompared: false, nativeCost: 999,
      nested: { nativeLedgerCompared: false } }, nested: { externalStatement: { nativeLedgerCompared: false } },
      nativeLedgerCompared: false })).toEqual({ externalStatement: { nativeLedgerCompared: false, nativeCost: null,
      nested: { nativeLedgerCompared: null } }, nested: { externalStatement: { nativeLedgerCompared: null } },
      nativeLedgerCompared: null });
    for (const unsafe of [true, 'false', 0, { amount: 999 }, [false]]) {
      expect(scrubServicePrincipalResponse({ externalStatement: { nativeLedgerCompared: unsafe } })
        .externalStatement.nativeLedgerCompared).toBeNull();
    }
  });
  it('shows only the approved customer-order commissions through the real interceptor', async () => {
    const split = [{ userId: 'employee', userName: 'Employee', role: 'sales_manager', pct: 5, supplierCost: 999 }];
    const body = { order: { commissionPct: 5, commissionAmount: 'USD 10', commissionSplit: split,
      purchaseCost: 'secret', nested: { commissionAmount: 'hidden' } },
      supplier: { commissionAmount: 'hidden' },
      items: [{ commissionAmount: 'USD 20', marginPct: 50 }] };
    const ctx = { switchToHttp: () => ({ getRequest: () => ({ user: { principalType: 'service' } }) }),
      getHandler: () => OperationalApiController.prototype.getSalesOrder } as never;
    const output = await lastValueFrom(new ServicePrincipalResponseInterceptor().intercept(ctx, { handle: () => of(body) })) as typeof body;
    expect(output.order).toMatchObject({ commissionPct: 5, commissionAmount: 'USD 10', purchaseCost: null,
      nested: { commissionAmount: null } });
    expect(output.order.commissionSplit).toEqual([{ userId: 'employee', userName: 'Employee', role: 'sales_manager', pct: 5, supplierCost: null }]);
    expect(output.supplier).toBeNull();
    expect(output.items[0]).toEqual({ commissionAmount: 'USD 20', marginPct: null });
    expect(scrubServicePrincipalResponse(body).order.commissionAmount).toBeNull();
    expect(body.order.purchaseCost).toBe('secret');
  });
  it('removes buying data by name at any depth and keeps the rest', () => {
    const input = {
      quotation: { id: 'q', totalAmount: '10.00', costPrice: '1' },
      currentRevision: {
        lines: [{ unitPrice: '10.00', costPrice: '1', unitCost: '1', marginPct: 9, waterfall: [{ a: 1 }], pricingBasisSnapshot: { x: 1 } }],
      },
      pricingPreview: { cost: 1 },
      supplierCompanyName: 'Hidden',
      nested: { deep: [{ supplierName: 'Hidden', vendorCode: 'Hidden', landedCostPerUnit: '5', keep: 'kept' }] },
      roles: ['customer', 'supplier'],
      timeline: [{ label: 'Hidden' }],
    };
    const output = scrubServicePrincipalResponse(input);

    expect(output.quotation).toEqual({ id: 'q', totalAmount: '10.00', costPrice: null });
    expect(output.currentRevision.lines[0]).toEqual({
      unitPrice: '10.00', costPrice: null, unitCost: null, marginPct: null, waterfall: null, pricingBasisSnapshot: null,
    });
    expect(output.pricingPreview).toBeNull();
    expect(output.timeline).toBeNull();
    expect(JSON.stringify(output)).not.toContain('Hidden');
    expect(output.nested.deep[0]?.keep).toBe('kept');
    expect(scrubServicePrincipalResponse({ baseToQuotationFxRate: '1', nativeCurrency: 'EUR', currencyCode: 'USD' })).toEqual({
      baseToQuotationFxRate: null, nativeCurrency: null, currencyCode: 'USD',
    });
    expect(output.roles).toEqual(['customer', 'supplier']);
  });

  it('keeps purchase order state and replacement names: they are not buying data', () => {
    const output = scrubServicePrincipalResponse({
      supplierConfirmedAt: '2026-01-01',
      supplierException: { kind: 'changed_terms', recordedAt: '2026-01-02', detail: 'Hidden', communicationId: 'Hidden' },
      alternativeProductName: 'Replacement',
      supplierName: 'Hidden',
      nativeUnitCost: '1',
      baseNative: '1',
    });
    expect(output).toEqual({
      supplierConfirmedAt: '2026-01-01',
      supplierException: { kind: 'changed_terms', recordedAt: '2026-01-02' },
      alternativeProductName: 'Replacement',
      supplierName: null,
      nativeUnitCost: null,
      baseNative: null,
    });
    expect(scrubServicePrincipalResponse({ supplierException: 'non_response' })).toEqual({ supplierException: 'non_response' });
    expect(scrubServicePrincipalResponse({ supplierException: null })).toEqual({ supplierException: null });
  });

  it('removes the approval reasons that speak of margin, and stock', () => {
    const output = scrubServicePrincipalResponse({
      approval: {
        state: 'requested',
        reasonSnapshot: 'Hidden low margin',
        decisionReason: 'Hidden',
        policySnapshot: { approvalReason: 'Hidden', totalAmount: 'Hidden', watchLinesCount: 1, thinLinesCount: 1 },
      },
      thinLinesCount: 1,
      watchLinesCount: 1,
      availability: { onHand: 5, reserved: 1, available: 4 },
    });
    expect(output).toEqual({
      approval: { state: 'requested', reasonSnapshot: null, decisionReason: null, policySnapshot: null },
      thinLinesCount: null,
      watchLinesCount: null,
      availability: null,
    });
  });

  it('leaves the source object alone: it may be the shared cache', () => {
    const input = { supplierName: 'Cached' };
    scrubServicePrincipalResponse(input);
    expect(input.supplierName).toBe('Cached');
  });

  it('shows who a task waits for only when it is a customer or internal', () => {
    const task = (waitingPartyType: string | null) => ({
      waitingPartyType, waitingPartyId: 'id', waitingPartyName: 'Party', waitingReason: 'Reason',
    });
    expect(scrubServicePrincipalResponse(task('customer')).waitingPartyName).toBe('Party');
    expect(scrubServicePrincipalResponse(task('internal')).waitingReason).toBe('Reason');
    for (const type of ['supplier', 'other', 'system', null]) {
      expect(scrubServicePrincipalResponse(task(type))).toEqual({
        waitingPartyType: type, waitingPartyId: null, waitingPartyName: null, waitingReason: null,
      });
    }
  });

  it('touches only service accounts', async () => {
    const interceptor = new ServicePrincipalResponseInterceptor();
    const body = { supplierName: 'Visible' };
    for (const principal of ['human', 'ai', undefined]) {
      await expect(lastValueFrom(interceptor.intercept(context(principal), { handle: () => of(body) }))).resolves.toBe(body);
    }
    await expect(lastValueFrom(interceptor.intercept(context('service'), { handle: () => of(body) }))).resolves.toEqual({ supplierName: null });
  });

  it('passes empty and binary responses through', () => {
    const file = new StreamableFile(Buffer.from('x'));
    expect(scrubServicePrincipalResponse(file)).toBe(file);
    expect(scrubServicePrincipalResponse(undefined)).toBeUndefined();
  });
});
