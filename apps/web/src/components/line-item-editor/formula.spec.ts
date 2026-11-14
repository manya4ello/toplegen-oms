import { evalFormula } from './formula';

describe('evalFormula', () => {
  describe('happy path', () => {
    it('evaluates simple addition', () => {
      expect(evalFormula('=2+3')).toBe(5);
    });

    it('evaluates subtraction with negative result', () => {
      expect(evalFormula('=3-10')).toBe(-7);
    });

    it('evaluates multiplication', () => {
      expect(evalFormula('=12*6')).toBe(72);
    });

    it('evaluates division', () => {
      expect(evalFormula('=10/4')).toBe(2.5);
    });

    it('honours operator precedence: * before +', () => {
      expect(evalFormula('=2 + 3 * 4')).toBe(14);
    });

    it('honours grouping with parentheses', () => {
      expect(evalFormula('=(2+3)*4')).toBe(20);
    });

    it('handles unary minus', () => {
      expect(evalFormula('=-5+10')).toBe(5);
    });

    it('handles unary plus', () => {
      expect(evalFormula('=+7')).toBe(7);
    });

    it('handles decimal literals', () => {
      expect(evalFormula('=1.5+0.25')).toBe(1.75);
    });

    it('tolerates whitespace inside the expression', () => {
      expect(evalFormula('= 1.5 ')).toBe(1.5);
      expect(evalFormula('=  10  *  2  ')).toBe(20);
    });

    it('handles a common VAT scenario', () => {
      expect(evalFormula('=100*1.2')).toBeCloseTo(120, 5);
    });
  });

  describe('rejection', () => {
    it('returns null without a leading equals sign', () => {
      expect(evalFormula('2+3')).toBeNull();
      expect(evalFormula('123.45')).toBeNull();
    });

    it('returns null for an empty formula', () => {
      expect(evalFormula('=')).toBeNull();
      expect(evalFormula('= ')).toBeNull();
    });

    it('returns null for unbalanced parentheses', () => {
      expect(evalFormula('=(1+2')).toBeNull();
      expect(evalFormula('=1+2)')).toBeNull();
    });

    it('returns null on division by zero', () => {
      expect(evalFormula('=10/0')).toBeNull();
      expect(evalFormula('=5/(2-2)')).toBeNull();
    });

    it('returns null on unknown identifiers', () => {
      expect(evalFormula('=foo')).toBeNull();
      expect(evalFormula('=A1+B1')).toBeNull();
    });

    it('returns null on trailing junk', () => {
      expect(evalFormula('=1 2')).toBeNull();
      expect(evalFormula('=1+1 abc')).toBeNull();
    });

    it('returns null when only whitespace follows the equals', () => {
      expect(evalFormula('=   ')).toBeNull();
    });
  });

  describe('safety — no eval / no Function()', () => {
    // The brief explicitly forbids eval/Function for the formula evaluator
    // (a pasted =fetch(...) must not execute). These cases verify that
    // anything resembling JS code is rejected at parse time.
    it.each([
      '=fetch("/api/secret")',
      '=alert(1)',
      '=window.location',
      '=this',
      '=function(){}',
      '=`a${b}c`',
    ])('rejects %s', (input) => {
      expect(evalFormula(input)).toBeNull();
    });
  });
});
