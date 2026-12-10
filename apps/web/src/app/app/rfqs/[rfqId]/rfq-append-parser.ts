export interface AppendLine { requestedText: string; quantity: number | null; uom: string }

/** Excel clipboard TSV, including quoted tabs/newlines and doubled quotes. */
export function parseAppendLines(text: string): AppendLine[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"' && (quoted || cell === '')) {
      if (quoted && text[index + 1] === '"') { cell += '"'; index++; }
      else quoted = !quoted;
    } else if (!quoted && (char === '\t' || char === '\n' || char === '\r')) {
      row.push(cell); cell = '';
      if (char !== '\t') {
        if (char === '\r' && text[index + 1] === '\n') index++;
        rows.push(row); row = [];
      }
    } else cell += char;
  }
  if (quoted) throw new Error('INVALID_TABLE');
  row.push(cell); rows.push(row);
  while (rows.length && rows[rows.length - 1]!.every(value => !value.trim())) rows.pop();
  if (!rows.length || rows.length > 500) throw new Error('INVALID_TABLE');
  return rows.map((values, index) => {
    const requestedText = values[0]?.trim() ?? '';
    const raw = values[1]?.trim().replace(',', '.') ?? '';
    const quantity = raw === '' ? null : Number(raw);
    const uom = values[2]?.trim() || 'pcs';
    if (values.length > 3 || !requestedText || requestedText.length > 2000 || uom.length > 32
      || (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9
        || quantity !== Math.round(quantity * 10000) / 10000))) throw new Error(String(index + 1));
    return { requestedText, quantity, uom };
  });
}
