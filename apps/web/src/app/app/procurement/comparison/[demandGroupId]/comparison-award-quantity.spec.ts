import {
  awardQuantityIssue,
  getAwardQuantityRule,
  visibleAwardQuantityIssue,
} from './comparison-award-quantity';

const baseCell = {
  moq: null,
  multiples: null,
};

describe('supplier award quantity rules', () => {
  it('uses MOQ as the minimum and supplier multiple as the input step', () => {
    expect(
      getAwardQuantityRule({ ...baseCell, moq: 10, multiples: 5 }, 40),
    ).toEqual({ min: 10, step: 5, hasValidQuantity: true });
  });

  it('blocks a single full-remaining choice that violates the supplier multiple', () => {
    expect(
      awardQuantityIssue({ ...baseCell, moq: 5, multiples: 5 }, 12, 12),
    ).toMatch(/multiple of 5/i);
  });

  it('reports when no valid supplier quantity fits inside remaining demand', () => {
    expect(
      getAwardQuantityRule({ ...baseCell, moq: 20, multiples: 5 }, 12),
    ).toEqual({ min: 20, step: 5, hasValidQuantity: false });
  });

  it('rejects malformed non-positive MOQ or multiple metadata', () => {
    expect(awardQuantityIssue({ ...baseCell, moq: 0 }, 1, 10)).toMatch(
      /invalid MOQ/i,
    );
    expect(awardQuantityIssue({ ...baseCell, multiples: 0 }, 1, 10)).toMatch(
      /invalid quantity multiple/i,
    );
  });

  it('does not show a quantity error after the demand is fully awarded', () => {
    expect(visibleAwardQuantityIssue(baseCell, 0, 0)).toBeNull();
  });
});
