import {
  getPricingPermissions,
  scrubPricingFieldsOnArray,
  scrubPricingFieldsOnObject,
  withScrubbedPricing,
} from './sensitive-pricing';
import type { AuthUser, PermissionCode } from './auth.types';

function actorWith(perms: PermissionCode[]): AuthUser {
  return {
    id: 'u1',
    tenantId: 'default',
    login: 'tester',
    displayName: 'Tester',
    roles: [],
    permissions: perms,
  };
}

describe('sensitive-pricing', () => {
  it('reveals supplier tier evidence only to callers with both commercial reads', () => {
    const fields = { tierPricingBasis: { lineTotal: '248.5' }, priceSchedule: { tiers: [{ unitPrice: '11' }] } };
    for (const permissions of [[], ['pricing.cost.read'], ['pricing.supplier_terms.read']] as PermissionCode[][]) {
      expect(withScrubbedPricing(fields, actorWith(permissions))).toEqual({ tierPricingBasis: null, priceSchedule: null });
    }
    expect(withScrubbedPricing(fields, actorWith(['pricing.cost.read', 'pricing.supplier_terms.read']))).toEqual(fields);
  });

  describe('getPricingPermissions', () => {
    it('reports false for all three when actor is null', () => {
      const result = getPricingPermissions(null);
      expect(result).toEqual({ cost: false, margin: false, supplierTerms: false });
    });

    it('detects each permission individually', () => {
      expect(getPricingPermissions(actorWith(['pricing.cost.read'])).cost).toBe(true);
      expect(getPricingPermissions(actorWith(['pricing.margin.read'])).margin).toBe(true);
      expect(getPricingPermissions(actorWith(['pricing.supplier_terms.read'])).supplierTerms).toBe(true);
    });

    it('reports true for all three when actor has all', () => {
      const result = getPricingPermissions(
        actorWith([
          'pricing.cost.read',
          'pricing.margin.read',
          'pricing.supplier_terms.read',
        ]),
      );
      expect(result).toEqual({ cost: true, margin: true, supplierTerms: true });
    });
  });

  describe('scrubPricingFieldsOnObject', () => {
    it('nullifies cost fields when cost permission is missing', () => {
      const obj = { costPrice: '100.00', unitCost: '95.00', other: 'keep' };
      scrubPricingFieldsOnObject(obj, { cost: false, margin: true, supplierTerms: true });
      expect(obj.costPrice).toBeNull();
      expect(obj.unitCost).toBeNull();
      expect(obj.other).toBe('keep');
    });

    it('nullifies margin fields when margin permission is missing', () => {
      const obj = { marginPct: 25, marginBand: 'healthy', unitPrice: '120.00' };
      scrubPricingFieldsOnObject(obj, { cost: true, margin: false, supplierTerms: true });
      expect(obj.marginPct).toBeNull();
      expect(obj.marginBand).toBeNull();
      expect(obj.unitPrice).toBe('120.00');
    });

    it('preserves all fields when actor has all permissions', () => {
      const obj = { costPrice: '100', marginPct: 20, unitPrice: '125' };
      scrubPricingFieldsOnObject(obj, { cost: true, margin: true, supplierTerms: true });
      expect(obj.costPrice).toBe('100');
      expect(obj.marginPct).toBe(20);
      expect(obj.unitPrice).toBe('125');
    });

    it('only touches keys that already exist on the object', () => {
      const obj = { unitPrice: '100' };
      scrubPricingFieldsOnObject(obj, { cost: false, margin: false, supplierTerms: false });
      expect('costPrice' in obj).toBe(false);
      expect('marginPct' in obj).toBe(false);
    });
  });

  describe('scrubPricingFieldsOnArray', () => {
    it('scrubs each item in the array', () => {
      const items = [
        { costPrice: '50', marginPct: 10 },
        { costPrice: '75', marginPct: 15 },
      ];
      scrubPricingFieldsOnArray(items, { cost: false, margin: false, supplierTerms: false });
      expect(items[0]!.costPrice).toBeNull();
      expect(items[0]!.marginPct).toBeNull();
      expect(items[1]!.costPrice).toBeNull();
      expect(items[1]!.marginPct).toBeNull();
    });
  });

  describe('withScrubbedPricing', () => {
    it('clones the input — original is not mutated', () => {
      const input = { costPrice: '100', marginPct: 20 };
      const result = withScrubbedPricing(input, actorWith([]));
      expect(input.costPrice).toBe('100');
      expect(input.marginPct).toBe(20);
      expect(result.costPrice).toBeNull();
      expect(result.marginPct).toBeNull();
    });

    it('recursively scrubs nested objects and arrays', () => {
      const workspace = {
        order: { totalAmount: '500', costPrice: '350' },
        currentRevision: {
          lines: [
            { id: 'l1', costPrice: '100', marginPct: 30, unitPrice: '130' },
            { id: 'l2', costPrice: '200', marginPct: 25, unitPrice: '250' },
          ],
        },
        timeline: [{ at: 'now', label: 'created' }],
      };
      const sales = actorWith(['pricing.margin.read']);  // margin yes, cost no
      const result = withScrubbedPricing(workspace, sales);
      expect(result.order.costPrice).toBeNull();
      expect(result.order.totalAmount).toBe('500');
      expect(result.currentRevision.lines[0]!.costPrice).toBeNull();
      expect(result.currentRevision.lines[0]!.marginPct).toBe(30);
      expect(result.currentRevision.lines[0]!.unitPrice).toBe('130');
      expect(result.currentRevision.lines[1]!.costPrice).toBeNull();
      expect(result.currentRevision.lines[1]!.marginPct).toBe(25);
      expect(result.timeline[0]!.label).toBe('created');
    });

    it('keeps margin visible while hiding U18 cost components', () => {
      const report = {
        avgPlannedMarginPct: 25,
        avgExpectedMarginPct: 20,
        avgActualMarginPct: 18,
        lines: [
          {
            plannedCostAmount: '100.00',
            expectedCostAmount: '110.00',
            actualCostAmount: '120.00',
            landedCostAmount: '10.00',
            currencyEffectAmount: '5.00',
            plannedMarginPct: 25,
            expectedMarginPct: 20,
            actualMarginPct: 18,
            actualMarginAmount: '45.00',
            deviation: -7,
          },
        ],
      };

      const result = withScrubbedPricing(
        report,
        actorWith(['pricing.margin.read']),
      );

      expect(result.lines[0]!.plannedCostAmount).toBeNull();
      expect(result.lines[0]!.expectedCostAmount).toBeNull();
      expect(result.lines[0]!.actualCostAmount).toBeNull();
      expect(result.lines[0]!.landedCostAmount).toBeNull();
      expect(result.lines[0]!.currencyEffectAmount).toBeNull();
      expect(result.lines[0]!.plannedMarginPct).toBe(25);
      expect(result.lines[0]!.expectedMarginPct).toBe(20);
      expect(result.lines[0]!.actualMarginPct).toBe(18);
      expect(result.lines[0]!.actualMarginAmount).toBe('45.00');
      expect(result.lines[0]!.deviation).toBe(-7);
    });

    it('preserves all fields for fully-permitted actor', () => {
      const workspace = {
        lines: [{ costPrice: '100', marginPct: 20, marginBand: 'healthy' }],
      };
      const director = actorWith([
        'pricing.cost.read',
        'pricing.margin.read',
        'pricing.supplier_terms.read',
      ]);
      const result = withScrubbedPricing(workspace, director);
      expect(result.lines[0]!.costPrice).toBe('100');
      expect(result.lines[0]!.marginPct).toBe(20);
      expect(result.lines[0]!.marginBand).toBe('healthy');
    });

    it('strips both cost and margin for unauthorized actor', () => {
      const line = { costPrice: '100', unitCost: '95', marginPct: 20, marginBand: 'healthy', unitPrice: '125' };
      const logistician = actorWith([]);  // none of the three reads
      const result = withScrubbedPricing(line, logistician);
      expect(result.costPrice).toBeNull();
      expect(result.unitCost).toBeNull();
      expect(result.marginPct).toBeNull();
      expect(result.marginBand).toBeNull();
      expect(result.unitPrice).toBe('125');
    });

    it('scrubs nested awarded-basis cost, supplier terms, and margin independently', () => {
      const workspace = {
        currentRevision: {
          lines: [
            {
              unitPrice: 'EUR 90.00',
              pricingBasisSnapshot: {
                quotationCurrency: 'EUR',
                quotationUnitCost: '72',
                plannedUnitPrice: '90',
                appliedMarkupPct: 25,
                plannedMarginPct: 20,
                plannedMarginAmount: 'EUR 180.00',
                appliedRule: { ruleId: 'rule-1', ruleValue: '25' },
                awards: [
                  {
                    awardId: 'award-1',
                    offerId: 'offer-1',
                    offerNo: 'OFF-001',
                    supplierCompanyId: 'supplier-1',
                    supplierName: 'Supplier One',
                    supplierReference: 'REF-1',
                    awardedQuantity: '10',
                    nativeCurrency: 'USD',
                    nativeUnitCost: '80',
                    baseCurrency: 'EUR',
                    baseUnitCost: '72',
                    quotationUnitCost: '72',
                    nativeToBaseFxRate: '0.9',
                    supplierValidUntil: '2099-08-31T00:00:00.000Z',
                  },
                ],
              },
            },
          ],
        },
      };

      const unauthorized = withScrubbedPricing(workspace, actorWith([]));
      const unauthorizedSnapshot =
        unauthorized.currentRevision.lines[0]!.pricingBasisSnapshot;
      expect(unauthorizedSnapshot.quotationUnitCost).toBeNull();
      expect(unauthorizedSnapshot.appliedMarkupPct).toBeNull();
      expect(unauthorizedSnapshot.plannedMarginPct).toBeNull();
      expect(unauthorizedSnapshot.plannedMarginAmount).toBeNull();
      expect(unauthorizedSnapshot.appliedRule).toBeNull();
      expect(unauthorizedSnapshot.awards).toBeNull();
      expect(unauthorized.currentRevision.lines[0]!.unitPrice).toBe('EUR 90.00');

      const costOnly = withScrubbedPricing(
        workspace,
        actorWith(['pricing.cost.read']),
      );
      expect(
        costOnly.currentRevision.lines[0]!.pricingBasisSnapshot
          .quotationUnitCost,
      ).toBeNull();
      expect(
        costOnly.currentRevision.lines[0]!.pricingBasisSnapshot.awards,
      ).toBeNull();
      expect(
        costOnly.currentRevision.lines[0]!.pricingBasisSnapshot.awards,
      ).toBeNull();

      const supplierTermsOnly = withScrubbedPricing(
        workspace,
        actorWith(['pricing.supplier_terms.read']),
      );
      expect(
        supplierTermsOnly.currentRevision.lines[0]!.pricingBasisSnapshot
          .quotationUnitCost,
      ).toBeNull();
      expect(
        supplierTermsOnly.currentRevision.lines[0]!.pricingBasisSnapshot
          .awards[0]!.supplierName,
      ).toBe('Supplier One');
      expect(
        supplierTermsOnly.currentRevision.lines[0]!.pricingBasisSnapshot
          .plannedMarginPct,
      ).toBeNull();

      const costAndSupplierTerms = withScrubbedPricing(
        workspace,
        actorWith(['pricing.cost.read', 'pricing.supplier_terms.read']),
      );
      expect(
        costAndSupplierTerms.currentRevision.lines[0]!.pricingBasisSnapshot
          .quotationUnitCost,
      ).toBe('72');
      expect(
        costAndSupplierTerms.currentRevision.lines[0]!.pricingBasisSnapshot
          .awards[0]!.nativeUnitCost,
      ).toBe('80');
      expect(
        costAndSupplierTerms.currentRevision.lines[0]!.pricingBasisSnapshot
          .awards[0]!.supplierName,
      ).toBe('Supplier One');
      expect(
        costAndSupplierTerms.currentRevision.lines[0]!.pricingBasisSnapshot
          .plannedMarginPct,
      ).toBeNull();

      expect(
        workspace.currentRevision.lines[0]!.pricingBasisSnapshot.awards[0]!
          .nativeUnitCost,
      ).toBe('80');
      expect(
        workspace.currentRevision.lines[0]!.pricingBasisSnapshot.awards[0]!
          .supplierName,
      ).toBe('Supplier One');
    });
  });

  describe('quotation workspace pricing preview', () => {
    const workspace = () => ({
      currentRevision: { lines: [{ unitPrice: 'EUR 630.00', costPrice: 'EUR 600.00', marginPct: 4.76, marginBand: 'thin' }] },
      pricingPreview: { totalAmount: 'EUR 1890.00', lines: [{ unitPrice: 'EUR 630.00', costBaseline: 'EUR 600.00', marginPercent: 4.76, marginBand: 'thin' }] },
    });
    const actor = (permissions: string[]) => ({ permissions }) as never;

    it('hides cost and margin from a quotation viewer or approver, keeping the customer price', () => {
      const scrubbed = withScrubbedPricing(workspace(), actor(['quotation.read']));
      expect(scrubbed.currentRevision.lines[0]).toEqual({ unitPrice: 'EUR 630.00', costPrice: null, marginPct: null, marginBand: null });
      expect(scrubbed.pricingPreview.lines[0]).toEqual({ unitPrice: 'EUR 630.00', costBaseline: null, marginPercent: null, marginBand: null });
    });

    it('shows a sales manager the margin but never the cost behind it', () => {
      const scrubbed = withScrubbedPricing(workspace(), actor(['quotation.read', 'pricing.margin.read']));
      expect(scrubbed.currentRevision.lines[0]).toMatchObject({ costPrice: null, marginPct: 4.76, marginBand: 'thin' });
      expect(scrubbed.pricingPreview.lines[0]).toMatchObject({ costBaseline: null, marginPercent: 4.76, marginBand: 'thin' });
    });
  });
});
