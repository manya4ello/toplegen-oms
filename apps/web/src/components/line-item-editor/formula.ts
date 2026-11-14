/**
 * Tiny formula evaluator for the Qty / numeric cells of LineItemEditor (FEAT-080).
 *
 * Per design brief §3.3: "formula support (`=2+3` в Qty cell)" — a
 * spreadsheet-style affordance, not a Lisp. We support only literals plus
 * `+ - * / ( )` so users can do `=10*1.18` for VAT-inclusive amounts or
 * `=12+6` for combined batch counts. Anything else falls through to plain
 * Number() parsing (e.g. `1234.5`).
 *
 * Implementation is a pure recursive-descent parser — no `eval()`, no
 * `Function()`, so a malicious paste of `=fetch("/api/...")` is harmless.
 *
 * On parse failure returns null; caller decides what to do (typically
 * keep the original draft text and surface a tier-warning validation).
 */

interface Token {
  kind: '+' | '-' | '*' | '/' | '(' | ')' | 'num' | 'eof';
  value?: number;
  pos: number;
}

function tokenize(src: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === ' ' || ch === '\t') { i += 1; continue; }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ kind: ch, pos: i });
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      while (i < src.length) {
        const c = src[i]!;
        if ((c >= '0' && c <= '9') || c === '.') i += 1;
        else break;
      }
      const numStr = src.slice(start, i);
      const value = Number(numStr);
      if (Number.isNaN(value)) return null;
      tokens.push({ kind: 'num', value, pos: start });
      continue;
    }
    return null; // unknown character
  }
  tokens.push({ kind: 'eof', pos: src.length });
  return tokens;
}

class Parser {
  pos = 0;
  constructor(private readonly tokens: Token[]) {}

  peek(): Token { return this.tokens[this.pos]!; }
  consume(): Token { return this.tokens[this.pos++]!; }

  /** expr := term (('+' | '-') term)* */
  parseExpr(): number | null {
    let left = this.parseTerm();
    if (left === null) return null;
    while (this.peek().kind === '+' || this.peek().kind === '-') {
      const op = this.consume().kind;
      const right = this.parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  /** term := unary (('*' | '/') unary)* */
  parseTerm(): number | null {
    let left = this.parseUnary();
    if (left === null) return null;
    while (this.peek().kind === '*' || this.peek().kind === '/') {
      const op = this.consume().kind;
      const right = this.parseUnary();
      if (right === null) return null;
      if (op === '/' && right === 0) return null;
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  /** unary := ('+' | '-') unary | primary */
  parseUnary(): number | null {
    if (this.peek().kind === '+') { this.consume(); return this.parseUnary(); }
    if (this.peek().kind === '-') {
      this.consume();
      const v = this.parseUnary();
      return v === null ? null : -v;
    }
    return this.parsePrimary();
  }

  /** primary := num | '(' expr ')' */
  parsePrimary(): number | null {
    const t = this.peek();
    if (t.kind === 'num') {
      this.consume();
      return t.value ?? null;
    }
    if (t.kind === '(') {
      this.consume();
      const v = this.parseExpr();
      if (v === null) return null;
      if (this.peek().kind !== ')') return null;
      this.consume();
      return v;
    }
    return null;
  }
}

/**
 * Evaluate a formula string. Returns the numeric result or null on parse
 * failure / division by zero. Caller decides whether to keep the original
 * input or replace it with the computed value.
 */
export function evalFormula(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('=')) return null;
  const tokens = tokenize(trimmed.slice(1));
  if (!tokens) return null;
  const parser = new Parser(tokens);
  const result = parser.parseExpr();
  if (result === null) return null;
  if (parser.peek().kind !== 'eof') return null;
  if (!Number.isFinite(result)) return null;
  return result;
}
