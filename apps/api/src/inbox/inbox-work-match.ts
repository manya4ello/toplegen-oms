export type WorkLine = {
  sku: string;
  qty: string;
  price?: string;
  currency?: string;
  due?: string;
  unit?: string;
};
export type WorkRecord = {
  type: string;
  id: string;
  number: string;
  refs: string[];
  lines: WorkLine[];
  hashes?: string[];
  source?: boolean;
};
export type WorkMatch = {
  state: 'new' | 'differences' | 'handled';
  reasons: string[];
  target?: { type: string; id: string; number: string };
};
export type MailEvidence = {
  subject: string;
  body: string;
  attachmentNames: string[];
  hashes: string[];
  unreadAttachments: boolean;
  extracted: WorkLine[];
};

const key = (s: string) => s.trim().normalize('NFKC').toUpperCase();
const words = /[\p{L}\p{N}]+(?:[-/._][\p{L}\p{N}]+)*/gu;
export function evidenceTokens(s: string): string[] {
  return [
    ...new Set(
      (s.match(words) ?? [])
        .map(key)
        .filter((w) => /\d/.test(w) && w.length <= 160),
    ),
  ];
}

function decimal(s: string) {
  return s
    .replace(',', '.')
    .replace(/^0+(?=\d)/, '')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
}
export function parseLine(s: string): WorkLine | null {
  const m = s
    .trim()
    .match(
      /^(?:SKU\s*[:=#]?\s*)?([\p{L}\d][\p{L}\d._/-]*)\s*[,; ]+\s*(?:qty\s*[:=]?\s*|[x×]\s*)(\d+(?:[.,]\d+)?)\s*(pcs?|ea|kg|m|шт\.?)?(?:\s*[,; ]+\s*(?:price\s*[:=]?\s*)?(\d+(?:[.,]\d+)?)\s*(USD|EUR|ILS|GBP|CNY))?(?:\s*[,; ]+\s*(?:due|delivery|срок)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}))?$/iu,
    );
  return m
    ? {
        sku: key(m[1]!),
        qty: m[2]!,
        unit: m[3],
        price: m[4],
        currency: m[5]?.toUpperCase(),
        due: m[6],
      }
    : null;
}
export function compareMail(
  mail: MailEvidence,
  candidates: WorkRecord[],
): WorkMatch {
  if (candidates.length !== 1)
    return {
      state: 'new',
      reasons: [candidates.length ? 'ambiguous' : 'no_match'],
    };
  const [doc] = candidates as [WorkRecord];
  const issues = new Set<string>();
  const facts: WorkLine[] = [];
  const refs = new Set([...doc.refs, doc.number].map(key));
  const hashCovered =
    mail.hashes.length > 0 &&
    mail.hashes.every((h) => doc.hashes?.includes(h)) &&
    !mail.unreadAttachments;
  if (mail.unreadAttachments || (mail.attachmentNames.length && !hashCovered))
    issues.add('attachment');
  for (const part of [mail.subject, ...mail.body.split(/\r?\n/)]) {
    const line = parseLine(part);
    if (line) {
      facts.push(line);
      continue;
    }
    let rest = part.replace(/^(?:(?:re|fw|fwd|ответ|пересылка)\s*:\s*)+/i, '');
    rest = rest.replace(words, (word) => (refs.has(key(word)) ? ' ' : word));
    rest = rest
      .replace(
        /\b(?:ref|rfq|po|order|invoice|attached|please find attached|quotation|hello|thanks|regards)\b/gi,
        ' ',
      )
      .replace(
        /(?:заказ|заявка|во вложении|спасибо|счёт|счет|приложен|добрый день)/gi,
        ' ',
      );
    if (rest.replace(/[\s:;,#№.[\]!-]/g, '')) issues.add('unverified_text');
  }
  for (const line of [...facts, ...mail.extracted]) {
    const found = doc.lines.filter((l) => key(l.sku) === key(line.sku));
    if (found.length !== 1) {
      issues.add('item:' + line.sku);
      continue;
    }
    const actual = found[0]!;
    if (!line.qty || decimal(actual.qty) !== decimal(line.qty))
      issues.add('quantity:' + line.sku);
    if (
      line.price &&
      (!actual.price ||
        decimal(actual.price) !== decimal(line.price) ||
        !line.currency ||
        line.currency !== actual.currency)
    )
      issues.add('price:' + line.sku);
    if (line.due && actual.due !== line.due) issues.add('due:' + line.sku);
    if (line.unit && key(line.unit) !== key(actual.unit ?? ''))
      issues.add('unit:' + line.sku);
  }
  if (new Set(facts.map((l) => l.sku)).size !== facts.length)
    issues.add('repeated_item');
  if (!facts.length && !hashCovered) issues.add('insufficient_detail');
  return {
    state: issues.size ? 'differences' : 'handled',
    target: { type: doc.type, id: doc.id, number: doc.number },
    reasons: issues.size
      ? [...issues]
      : [hashCovered ? 'same_document' : 'all_items_match'],
  };
}

export function recheckSince(end: Date, days: number): Date {
  const start = new Date(end);
  for (let n = 0; n < days; ) {
    start.setUTCDate(start.getUTCDate() - 1);
    if (![5, 6].includes(start.getUTCDay())) n++;
  }
  return start;
}
