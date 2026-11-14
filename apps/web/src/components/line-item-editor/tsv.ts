/**
 * TSV (tab-separated values) helpers for clipboard copy/paste in the
 * LineItemEditor (FEAT-080).
 *
 * Excel uses tabs between columns and \r\n between rows when you copy a
 * range. Google Sheets behaves the same. The serialisers here match that
 * format so a round-trip Excel → editor → Excel preserves the data.
 *
 * Cell encoding rules (per RFC 4180-style conventions used by Excel):
 *   - When a cell contains tab, newline, or double-quote, it is wrapped in
 *     double quotes and any inner double-quotes are doubled.
 *   - Otherwise the cell is emitted as plain text.
 *   - Formula-like text is prefixed with an apostrophe for spreadsheet safety.
 *     A WORD JOINER records that this prefix is internal protection, so the
 *     editor can remove it when the TSV is pasted back. WORD JOINER-prefixed
 *     input is escaped to keep the encoding reversible.
 *
 * The parser is tolerant: it accepts \n, \r\n, or \r as line endings, and
 * a trailing newline does not produce a phantom empty row.
 */

export function rowsToTsv(rows: string[][]): string {
  return rows.map((cells) => cells.map(encodeCell).join('\t')).join('\r\n');
}

export function tsvToRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;
  const flushCell = () => { row.push(decodeCell(cell)); cell = ''; };
  const flushRow = () => { rows.push(row); row = []; };

  while (i < input.length) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i += 1; continue;
      }
      cell += ch; i += 1; continue;
    }
    if (ch === '"' && cell === '') { inQuotes = true; i += 1; continue; }
    if (ch === '\t') { flushCell(); i += 1; continue; }
    if (ch === '\n') { flushCell(); flushRow(); i += 1; continue; }
    if (ch === '\r') {
      flushCell(); flushRow();
      i += input[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    cell += ch; i += 1;
  }
  // Flush trailing cell only if it has content or other cells were started —
  // avoids producing a phantom row for a trailing newline.
  if (cell !== '' || row.length > 0) {
    flushCell();
    flushRow();
  }
  return rows;
}

function escapeCell(cell: string): string {
  if (cell.includes('\t') || cell.includes('\n') || cell.includes('\r') || cell.includes('"')) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

// WORD JOINER is invisible in spreadsheet cells. It marks our protection so
// the parser can restore the original value when that prefix is copied back
// unchanged. Bare marker text is preserved because it may be external data.
const TSV_ESCAPE_MARKER = '\u2060';
const FORMULA_PREFIX = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u;
const SIGNED_NUMBER = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const EDGE_IGNORABLES = /^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu;

function encodeCell(cell: string): string {
  if (isFormulaLikeText(cell)) {
    // Keep the apostrophe as the first character for spreadsheet paste. The
    // marker lets tsvToRows undo our protection without guessing whether a
    // genuine leading apostrophe was user data.
    return escapeCell(`'${TSV_ESCAPE_MARKER}${cell}`);
  }

  // Escape the reserved marker namespace, including the apostrophe+marker
  // sequence, so decoding never consumes a genuine user prefix.
  if (cell.startsWith(TSV_ESCAPE_MARKER) || cell.startsWith(`'${TSV_ESCAPE_MARKER}`)) {
    return escapeCell(`${TSV_ESCAPE_MARKER}${cell}`);
  }

  return escapeCell(cell);
}

function decodeCell(cell: string): string {
  if (cell.startsWith(`'${TSV_ESCAPE_MARKER}`)) {
    return cell.slice(1 + TSV_ESCAPE_MARKER.length);
  }
  if (cell.startsWith(`${TSV_ESCAPE_MARKER}${TSV_ESCAPE_MARKER}`)) {
    return cell.slice(TSV_ESCAPE_MARKER.length);
  }
  if (cell.startsWith(`${TSV_ESCAPE_MARKER}'${TSV_ESCAPE_MARKER}`)) {
    return cell.slice(TSV_ESCAPE_MARKER.length);
  }
  // Do not guess whether a bare marker came from an external spreadsheet.
  // Raw pasted values may genuinely begin with WORD JOINER, including before
  // formula-like text. Only undo the unambiguous prefixes emitted above.
  return cell;
}

function isFormulaLikeText(cell: string): boolean {
  if (!FORMULA_PREFIX.test(cell)) return false;

  const trimmed = cell.replace(EDGE_IGNORABLES, '');
  return !SIGNED_NUMBER.test(trimmed);
}
