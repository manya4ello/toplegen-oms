import { DocumentPdfRenderer } from './document-pdf.renderer';
import { spawnSync } from 'node:child_process';
import type {
  DocumentLanguage,
  DocumentRenderSnapshot,
} from './document-generation.types';

function snapshot(language: DocumentLanguage): DocumentRenderSnapshot {
  return {
    language,
    documentType: 'quotation',
    referenceNo: 'QT-2026-0001',
    revisionNo: 2,
    version: 1,
    generatedAt: '2026-07-14T10:00:00.000Z',
    ourCompany: {
      name: language === 'ru' ? 'Нордвинд Сапплай' : language === 'he' ? 'דלתא לג׳ן' : 'Northwind Supply',
      address: 'Haifa',
      phone: '+972-4-000-0000',
      email: 'sales@example.test',
      taxId: 'IL-001',
    },
    counterpartyName:
      language === 'ru' ? 'Клиент' : language === 'he' ? 'לקוח בדיקה' : 'Test Customer',
    currencyCode: 'EUR',
    validUntil: '2026-08-31T23:59:59.000Z',
    incoterm: 'EXW Haifa',
    paymentTerms: 'Net 30',
    subtotal: 'EUR 2400.00',
    totalAmount: 'EUR 2400.00',
    notes: language === 'he' ? 'הערה עם מספר 123' : 'Commercial note',
    lines: [
      {
        description:
          language === 'ru'
            ? 'Твердосплавная фреза'
            : language === 'he'
              ? 'כרסום קרביד SKU-42'
              : 'Carbide end mill',
        quantity: '3',
        uom: 'pcs',
        unitPrice: 'EUR 800.00',
        lineTotal: 'EUR 2400.00',
      },
    ],
  };
}

function extractPdfText(pdf: Buffer): {
  total: number;
  pages: Array<{ num: number; text: string }>;
  text: string;
} {
  const script = [
    "const { PDFParse } = require('pdf-parse');",
    "let input = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', chunk => { input += chunk; });",
    "process.stdin.on('end', async () => {",
    "  const parser = new PDFParse({ data: Buffer.from(input, 'base64') });",
    "  try {",
    "    const result = await parser.getText();",
    "    process.stdout.write(JSON.stringify({ total: result.total, pages: result.pages, text: result.text }));",
    "  } finally { await parser.destroy(); }",
    "});",
  ].join('\n');
  const result = spawnSync(
    process.execPath,
    ['--experimental-vm-modules', '-e', script],
    {
      cwd: process.cwd(),
      input: pdf.toString('base64'),
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || `PDF extraction failed (${result.status})`);
  }
  return JSON.parse(result.stdout) as {
    total: number;
    pages: Array<{ num: number; text: string }>;
    text: string;
  };
}

describe('DocumentPdfRenderer', () => {
  const renderer = new DocumentPdfRenderer();

  it.each(['en', 'ru', 'he'] as DocumentLanguage[])(
    'generates a real Unicode PDF artifact for %s',
    async (language) => {
      const pdf = await renderer.render(
        language === 'ru'
          ? 'Коммерческое предложение'
          : language === 'he'
            ? 'הצעת מחיר'
            : 'Quotation',
        snapshot(language),
      );

      expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(pdf.length).toBeGreaterThan(5_000);
      const syntax = pdf.toString('latin1');
      expect(syntax).toContain('%%EOF');
      expect(syntax).toContain('/FontFile2');
      expect(syntax).toContain('/ToUnicode');
      expect(syntax.match(/\/Type \/Page\b/g)).toHaveLength(1);
    },
  );

  it('prints no payable total in the real PDF when the tax position is unknown', async () => {
    const unknown = snapshot('en');
    unknown.subtotal = 'EUR 995.00';
    unknown.totalAmount = undefined;
    unknown.details = [{ label: 'VAT', value: 'Not determined' }];

    const text = extractPdfText(await renderer.render('Quotation', unknown)).text.replace(/\s+/gu, ' ');

    expect(text).toMatch(/Subtotal: EUR 995\.00/);
    expect(text).toMatch(/VAT: Not determined/);
    expect(text).not.toMatch(/\bTotal: /);
    expect(text).not.toMatch(/VAT\s*0\s*%/);
  });

  it('paginates a long quotation', async () => {
    const long = snapshot('en');
    long.lines = Array.from({ length: 80 }, (_, index) => ({
      description: `Catalog line ${index + 1} with a sufficiently long description`,
      quantity: String(index + 1),
      uom: 'pcs',
      unitPrice: 'EUR 12.50',
      lineTotal: `EUR ${((index + 1) * 12.5).toFixed(2)}`,
    }));

    const pdf = await renderer.render('Quotation QT-2026-0001', long);
    const pages = pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? [];
    expect(pages.length).toBeGreaterThan(1);
  });

  it('keeps a boundary row intact and does not orphan totals on extra pages', async () => {
    const boundary = snapshot('en');
    boundary.lines = [
      ...Array.from({ length: 17 }, (_, index) => ({
        description: `Short catalog line ${index + 1}`,
        quantity: '1',
        uom: 'pcs',
        unitPrice: 'EUR 1.00',
        lineTotal: 'EUR 1.00',
      })),
      {
        description: `${'Boundary description '.repeat(30)} SENTINEL-END-MUST-RENDER`,
        quantity: '777',
        uom: 'pcs',
        unitPrice: 'EUR 12.50',
        lineTotal: 'EUR 9625.00',
      },
    ];
    boundary.subtotal = 'EUR 9625.00';
    boundary.totalAmount = 'EUR 9625.00';

    const pdf = await renderer.render('Boundary quotation', boundary);
    const text = extractPdfText(pdf);
    expect(text.total).toBe(2);
    const sentinelPage = text.pages.find((page) =>
      page.text.includes('SENTINEL-END-MUST-RENDER'),
    );
    expect(sentinelPage?.text).toContain('777 pcs');
    expect(text.pages.at(-1)?.text).toContain('Total: EUR 9625.00');
  });

  it('wraps a long Hebrew description without dropping its LTR tail sentinel', async () => {
    const hebrew = snapshot('he');
    hebrew.lines = [
      {
        description: `${'תיאור מוצר ארוך עם פרטים טכניים '.repeat(18)} SENTINEL-END-MUST-RENDER`,
        quantity: '3',
        uom: 'pcs',
        unitPrice: 'EUR 800.00',
        lineTotal: 'EUR 2400.00',
      },
    ];

    const pdf = await renderer.render('הצעת מחיר', hebrew);
    const text = extractPdfText(pdf);
    expect(text.text).toContain('SENTINEL-END-MUST-RENDER');
    expect(text.text).toContain('3 pcs');
    expect(text.text).toContain('+972-4-000-0000');
  });

  it.each(['en', 'he'] as DocumentLanguage[])(
    'renders section, priced product, and note in exact order for %s',
    async (language) => {
      const ordered = snapshot(language);
      ordered.layoutRows = [
        {
          id: 'section-1',
          type: 'section',
          text: language === 'he' ? 'ציוד ראשי' : 'Primary equipment',
        },
        { type: 'product', lineNo: 1, ...ordered.lines[0] },
        {
          id: 'note-1',
          type: 'note',
          text: language === 'he' ? 'התקנה לפני הפעלה' : 'Install before commissioning',
        },
      ];

      const pdf = await renderer.render('Ordered quotation', ordered);
      // PDF text extractors can report separately positioned RTL words with
      // tabs instead of spaces. Normalize only whitespace; row order and
      // visible content must still match exactly.
      const text = extractPdfText(pdf).text.replace(/\s+/gu, ' ');
      const section = language === 'he' ? 'ציוד ראשי' : 'Primary equipment';
      const product = language === 'he' ? 'כרסום קרביד' : 'Carbide end mill';
      const note = language === 'he' ? 'התקנה לפני הפעלה' : 'Install before commissioning';

      expect(text.indexOf(section)).toBeGreaterThanOrEqual(0);
      expect(text.indexOf(product)).toBeGreaterThan(text.indexOf(section));
      expect(text.indexOf(note)).toBeGreaterThan(text.indexOf(product));
      expect(text.match(/EUR 800\.00/g)).toHaveLength(1);
    },
  );
});
