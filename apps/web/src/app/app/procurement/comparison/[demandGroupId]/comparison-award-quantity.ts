type QuantityConstraints = {
  moq: number | null;
  multiples: number | null;
};

const QUANTITY_EPSILON = 1e-6;
const DEFAULT_QUANTITY_STEP = 0.01;

export interface AwardQuantityRule {
  min: number;
  step: number;
  hasValidQuantity: boolean;
}

export function getAwardQuantityRule(
  constraints: QuantityConstraints,
  remaining: number,
): AwardQuantityRule {
  const moq = constraints.moq;
  const multiple = constraints.multiples;
  if (
    (moq !== null && (!Number.isFinite(moq) || moq <= 0)) ||
    (multiple !== null && (!Number.isFinite(multiple) || multiple <= 0))
  ) {
    return {
      min: DEFAULT_QUANTITY_STEP,
      step: DEFAULT_QUANTITY_STEP,
      hasValidQuantity: false,
    };
  }

  const step = multiple ?? DEFAULT_QUANTITY_STEP;
  let min = moq ?? step;
  if (multiple !== null) {
    min = Math.ceil((min - QUANTITY_EPSILON) / multiple) * multiple;
  }
  return {
    min,
    step,
    hasValidQuantity: min <= remaining + QUANTITY_EPSILON,
  };
}

export function awardQuantityIssue(
  constraints: QuantityConstraints,
  quantity: number,
  remaining: number,
): string | null {
  if (
    constraints.moq !== null &&
    (!Number.isFinite(constraints.moq) || constraints.moq <= 0)
  ) {
    return 'Supplier offer has an invalid MOQ and must be corrected.';
  }
  if (
    constraints.multiples !== null &&
    (!Number.isFinite(constraints.multiples) || constraints.multiples <= 0)
  ) {
    return 'Supplier offer has an invalid quantity multiple and must be corrected.';
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return 'Award quantity must be positive.';
  }
  if (quantity > remaining + QUANTITY_EPSILON) {
    return `Award quantity exceeds the remaining demand of ${remaining}.`;
  }
  if (
    constraints.moq !== null &&
    quantity + QUANTITY_EPSILON < constraints.moq
  ) {
    return `Award quantity must be at least the supplier MOQ of ${constraints.moq}.`;
  }
  if (constraints.multiples !== null) {
    const quotient = quantity / constraints.multiples;
    if (Math.abs(quotient - Math.round(quotient)) > QUANTITY_EPSILON) {
      return `Award quantity must be a multiple of ${constraints.multiples}.`;
    }
  }
  return null;
}

export function visibleAwardQuantityIssue(
  constraints: QuantityConstraints,
  quantity: number,
  remaining: number,
): string | null {
  if (remaining <= QUANTITY_EPSILON) return null;
  return awardQuantityIssue(constraints, quantity, remaining);
}
