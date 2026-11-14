import { Injectable } from '@nestjs/common';
import bidiFactory from 'bidi-js';
import { dirname, join } from 'node:path';
import PDFDocument from 'pdfkit';
import type {
  DocumentLanguage,
  DocumentRenderSnapshot,
} from './document-generation.types';

const bidi = bidiFactory();
const fontPackageRoot = dirname(
  require.resolve('dejavu-fonts-ttf/package.json'),
);
const REGULAR_FONT = join(fontPackageRoot, 'ttf', 'DejaVuSans.ttf');
const BOLD_FONT = join(fontPackageRoot, 'ttf', 'DejaVuSans-Bold.ttf');

const LABELS = {
  en: {
    customer: 'Customer',
    generated: 'Generated',
    validUntil: 'Valid until',
    incoterm: 'Incoterm',
    paymentTerms: 'Payment terms',
    description: 'Description',
    quantity: 'Qty',
    unitPrice: 'Unit price',
    lineTotal: 'Total',
    subtotal: 'Subtotal',
    grandTotal: 'Total',
    notes: 'Notes',
    page: 'Page',
  },
  ru: {
    customer: 'Клиент',
    generated: 'Сформировано',
    validUntil: 'Действительно до',
    incoterm: 'Условия поставки',
    paymentTerms: 'Условия оплаты',
    description: 'Наименование',
    quantity: 'Кол-во',
    unitPrice: 'Цена',
    lineTotal: 'Сумма',
    subtotal: 'Подытог',
    grandTotal: 'Итого',
    notes: 'Примечания',
    page: 'Страница',
  },
  he: {
    customer: 'לקוח',
    generated: 'נוצר',
    validUntil: 'בתוקף עד',
    incoterm: 'תנאי אספקה',
    paymentTerms: 'תנאי תשלום',
    description: 'תיאור',
    quantity: 'כמות',
    unitPrice: 'מחיר יחידה',
    lineTotal: 'סה״כ',
    subtotal: 'סכום ביניים',
    grandTotal: 'סה״כ',
    notes: 'הערות',
    page: 'עמוד',
  },
} as const;

const HE_DOCUMENT_TITLES: Record<string, string> = {
  quotation: 'הצעת מחיר',
  specification: 'מפרט',
  invoice: 'חשבונית',
  sales_order: 'אישור הזמנה',
  shipment: 'הודעת משלוח',
  cmr: 'CMR',
  packing_list: 'רשימת אריזה',
  consignment_note: 'שטר מטען',
  bill_of_lading: 'שטר מטען ימי',
  air_waybill: 'שטר מטען אווירי',
  certificate_of_origin: 'תעודת מקור',
  technical_description: 'תיאור טכני',
};

@Injectable()
export class DocumentPdfRenderer {
  render(
    title: string,
    snapshot: DocumentRenderSnapshot,
  ): Promise<Buffer> {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 48, right: 48, bottom: 54, left: 48 },
      bufferPages: true,
      info: {
        Title: title,
        Author: snapshot.ourCompany.name,
        Subject: `${snapshot.documentType}:${snapshot.referenceNo}`,
      },
    });
    doc.registerFont('Toplegen', REGULAR_FONT);
    doc.registerFont('Toplegen-Bold', BOLD_FONT);

    const chunks: Buffer[] = [];
    const result = new Promise<Buffer>((resolve, reject) => {
      doc.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    this.renderContent(doc, title, snapshot);
    this.addPageNumbers(doc, snapshot.language);
    doc.end();
    return result;
  }

  private renderContent(
    doc: PDFKit.PDFDocument,
    title: string,
    snapshot: DocumentRenderSnapshot,
  ): void {
    const language = snapshot.language;
    const labels = LABELS[language];
    const rtl = language === 'he';
    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    doc.font('Toplegen-Bold').fontSize(18).fillColor('#0f172a');
    if (rtl) {
      const companyY = doc.y;
      this.rtlCell(
        doc,
        snapshot.ourCompany.name,
        doc.page.margins.left,
        companyY,
        pageWidth,
      );
      doc.y = companyY + 22;
    } else {
      doc.text(snapshot.ourCompany.name, { align: 'left' });
    }
    doc.font('Toplegen').fontSize(9).fillColor('#475569');
    if (rtl) {
      const companyLineY = doc.y;
      this.rtlSegments(
        doc,
        this.companySegments(snapshot),
        doc.page.margins.left,
        companyLineY,
        pageWidth,
      );
      doc.y = companyLineY + 13;
    } else {
      doc.text(this.companyLine(snapshot), { align: 'left' });
    }

    doc.moveDown(1.2);
    doc.font('Toplegen-Bold').fontSize(16).fillColor('#1e3a8a');
    if (rtl) {
      const titleY = doc.y;
      this.rtlCell(
        doc,
        HE_DOCUMENT_TITLES[snapshot.documentType] ?? snapshot.documentType,
        doc.page.margins.left,
        titleY,
        pageWidth,
      );
      doc.y = titleY + 20;
      const referenceY = doc.y;
      const reference = [
        snapshot.referenceNo,
        snapshot.revisionNo ? `R${snapshot.revisionNo}` : null,
        `v${snapshot.version}`,
      ]
        .filter(Boolean)
        .join(' · ');
      doc.font('Toplegen').fontSize(11).text(
        `\u200e${reference}`,
        doc.page.margins.left,
        referenceY,
        { width: pageWidth, align: 'right', lineBreak: false },
      );
      doc.y = referenceY + 15;
    } else {
      doc.text(title, { align: 'left' });
    }
    doc.moveDown(0.5);

    this.metaLine(doc, labels.generated, snapshot.generatedAt, language);
    this.metaLine(doc, labels.customer, snapshot.counterpartyName, language);
    if (snapshot.validUntil) {
      this.metaLine(doc, labels.validUntil, snapshot.validUntil, language);
    }
    if (snapshot.incoterm) {
      this.metaLine(doc, labels.incoterm, snapshot.incoterm, language);
    }
    if (snapshot.paymentTerms) {
      this.metaLine(doc, labels.paymentTerms, snapshot.paymentTerms, language);
    }
    for (const detail of snapshot.details ?? []) {
      this.metaLine(doc, detail.label, detail.value, language);
    }

    doc.moveDown(0.8);
    this.tableHeader(doc, language, pageWidth);
    const layoutRows =
      snapshot.layoutRows ??
      snapshot.lines.map((line, index) => ({
        type: 'product' as const,
        lineNo: index + 1,
        ...line,
      }));
    let productLineNo = 0;
    for (const row of layoutRows) {
      if (row.type === 'product') {
        productLineNo += 1;
        const rowHeight = this.tableRowHeight(doc, row, language, pageWidth);
        this.ensureLineSpace(doc, language, pageWidth, rowHeight);
        this.tableRow(
          doc,
          row.lineNo || productLineNo,
          row,
          language,
          pageWidth,
          rowHeight,
        );
        continue;
      }
      const rowHeight = this.structuralRowHeight(
        doc,
        row.text,
        language,
        pageWidth,
      );
      this.ensureLineSpace(doc, language, pageWidth, rowHeight);
      this.structuralRow(
        doc,
        row.type,
        row.text,
        language,
        pageWidth,
        rowHeight,
      );
    }

    const totalsHeight =
      (snapshot.subtotal ? 15 : 0) +
      (snapshot.totalAmount ? 18 : 0) +
      12;
    this.ensureBlockSpace(doc, totalsHeight);
    doc.moveDown(0.6);
    const totalsX = doc.page.margins.left + pageWidth * 0.55;
    const totalsWidth = pageWidth * 0.45;
    if (snapshot.subtotal) {
      this.totalLine(
        doc,
        labels.subtotal,
        snapshot.subtotal,
        totalsX,
        totalsWidth,
        language,
        false,
      );
    }
    if (snapshot.totalAmount) {
      this.totalLine(
        doc,
        labels.grandTotal,
        snapshot.totalAmount,
        totalsX,
        totalsWidth,
        language,
        true,
      );
    }

    if (snapshot.notes?.trim()) {
      doc.font('Toplegen').fontSize(9);
      const notesWidth =
        doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const notesBodyHeight = rtl
        ? 14
        : doc.heightOfString(snapshot.notes, { width: notesWidth });
      this.ensureBlockSpace(doc, notesBodyHeight + 36);
      doc.moveDown(1);
      doc
        .font('Toplegen-Bold')
        .fontSize(9)
        .fillColor('#334155')
        .text(labels.notes, {
          align: rtl ? 'right' : 'left',
        });
      doc.font('Toplegen').fontSize(9).fillColor('#475569');
      if (rtl) {
        const y = doc.y;
        const width =
          doc.page.width - doc.page.margins.left - doc.page.margins.right;
        this.rtlCell(
          doc,
          snapshot.notes,
          doc.page.margins.left,
          y,
          width,
        );
        doc.y = y + 14;
      } else {
        doc.text(snapshot.notes, { align: 'left' });
      }
    }
  }

  private companyLine(snapshot: DocumentRenderSnapshot): string {
    return this.companySegments(snapshot).join(' · ');
  }

  private companySegments(snapshot: DocumentRenderSnapshot): string[] {
    return [
      snapshot.ourCompany.address,
      snapshot.ourCompany.phone,
      snapshot.ourCompany.email,
      snapshot.ourCompany.taxId,
    ].filter((value): value is string => Boolean(value));
  }

  private metaLine(
    doc: PDFKit.PDFDocument,
    label: string,
    value: string | null,
    language: DocumentLanguage,
  ): void {
    if (!value) return;
    doc.font('Toplegen').fontSize(9).fillColor('#334155');
    if (language === 'he') {
      const x = doc.page.margins.left;
      const width = doc.page.width - x - doc.page.margins.right;
      const y = doc.y;
      this.rtlCell(doc, label, x + width * 0.68, y, width * 0.32);
      this.rtlCell(doc, value, x, y, width * 0.64);
      doc.y = y + 14;
      return;
    }
    doc.text(`${label}: ${value}`, { align: 'left' });
  }

  private tableHeader(
    doc: PDFKit.PDFDocument,
    language: DocumentLanguage,
    width: number,
  ): void {
    const labels = LABELS[language];
    const x = doc.page.margins.left;
    const y = doc.y;
    const columns = this.columns(width);
    doc.rect(x, y, width, 24).fill('#e0e7ff');
    doc.font('Toplegen-Bold').fontSize(8).fillColor('#1e293b');
    this.cell(doc, '#', x, y + 7, columns[0], 'center', language);
    this.cell(doc, labels.description, x + columns[0], y + 7, columns[1], language === 'he' ? 'right' : 'left', language);
    this.cell(doc, labels.quantity, x + columns[0] + columns[1], y + 7, columns[2], 'right', language);
    this.cell(doc, labels.unitPrice, x + columns[0] + columns[1] + columns[2], y + 7, columns[3], 'right', language);
    this.cell(doc, labels.lineTotal, x + columns[0] + columns[1] + columns[2] + columns[3], y + 7, columns[4], 'right', language);
    doc.y = y + 27;
  }

  private tableRow(
    doc: PDFKit.PDFDocument,
    lineNo: number,
    line: DocumentRenderSnapshot['lines'][number],
    language: DocumentLanguage,
    width: number,
    height: number,
  ): void {
    const x = doc.page.margins.left;
    const y = doc.y;
    const columns = this.columns(width);
    doc.rect(x, y, width, height).fill(lineNo % 2 === 0 ? '#f8fafc' : '#ffffff');
    doc.fillColor('#334155').font('Toplegen').fontSize(8);
    this.cell(doc, String(lineNo), x, y + 7, columns[0], 'center', language);
    if (language === 'he') {
      this.rtlBlock(
        doc,
        line.description,
        x + columns[0] + 4,
        y + 6,
        columns[1] - 8,
        10,
      );
    } else {
      doc.text(line.description, x + columns[0] + 4, y + 6, {
        width: columns[1] - 8,
        height: height - 10,
        align: 'left',
        ellipsis: true,
      });
    }
    this.cell(doc, `${line.quantity} ${line.uom}`, x + columns[0] + columns[1], y + 7, columns[2], 'right', language);
    this.cell(doc, line.unitPrice ?? '—', x + columns[0] + columns[1] + columns[2], y + 7, columns[3], 'right', language);
    this.cell(doc, line.lineTotal ?? '—', x + columns[0] + columns[1] + columns[2] + columns[3], y + 7, columns[4], 'right', language);
    doc.y = y + height + 2;
  }

  private structuralRow(
    doc: PDFKit.PDFDocument,
    type: 'section' | 'note',
    text: string,
    language: DocumentLanguage,
    width: number,
    height: number,
  ): void {
    const x = doc.page.margins.left;
    const y = doc.y;
    const isSection = type === 'section';
    doc
      .rect(x, y, width, height)
      .fill(isSection ? '#eef3ff' : '#fafbfc');
    doc
      .fillColor(isSection ? '#1f56e6' : '#374151')
      .font(isSection ? 'Toplegen-Bold' : 'Toplegen')
      .fontSize(8);
    if (language === 'he') {
      this.rtlBlock(doc, text, x + 8, y + 7, width - 16, 10);
    } else {
      doc.text(text, x + 8, y + 7, {
        width: width - 16,
        height: height - 10,
        align: 'left',
        ellipsis: true,
      });
    }
    doc.y = y + height + 2;
  }

  private structuralRowHeight(
    doc: PDFKit.PDFDocument,
    text: string,
    language: DocumentLanguage,
    width: number,
  ): number {
    doc.font('Toplegen').fontSize(8);
    const textHeight =
      language === 'he'
        ? this.wrapTextLines(doc, text, width - 16).length * 10
        : doc.heightOfString(text, { width: width - 16 });
    const pageBodyHeight =
      doc.page.height -
      doc.page.margins.top -
      doc.page.margins.bottom -
      27 -
      28;
    return Math.min(pageBodyHeight, Math.max(25, textHeight + 12));
  }

  private ensureLineSpace(
    doc: PDFKit.PDFDocument,
    language: DocumentLanguage,
    width: number,
    rowHeight: number,
  ): void {
    const availableBottom = doc.page.height - doc.page.margins.bottom - 28;
    if (doc.y + rowHeight + 2 <= availableBottom) return;
    doc.addPage();
    this.tableHeader(doc, language, width);
  }

  private tableRowHeight(
    doc: PDFKit.PDFDocument,
    line: DocumentRenderSnapshot['lines'][number],
    language: DocumentLanguage,
    width: number,
  ): number {
    const columns = this.columns(width);
    doc.font('Toplegen').fontSize(8);
    const descriptionHeight =
      language === 'he'
        ? this.wrapTextLines(doc, line.description, columns[1] - 8).length * 10
        : doc.heightOfString(line.description, { width: columns[1] - 8 });
    const pageBodyHeight =
      doc.page.height -
      doc.page.margins.top -
      doc.page.margins.bottom -
      27 -
      28;
    return Math.min(pageBodyHeight, Math.max(25, descriptionHeight + 10));
  }

  private ensureBlockSpace(
    doc: PDFKit.PDFDocument,
    blockHeight: number,
  ): void {
    const availableBottom = doc.page.height - doc.page.margins.bottom - 28;
    if (doc.y + blockHeight <= availableBottom) return;
    doc.addPage();
  }

  private totalLine(
    doc: PDFKit.PDFDocument,
    label: string,
    value: string,
    x: number,
    width: number,
    language: DocumentLanguage,
    strong: boolean,
  ): void {
    const y = doc.y;
    doc
      .font(strong ? 'Toplegen-Bold' : 'Toplegen')
      .fontSize(strong ? 11 : 9)
      .fillColor(strong ? '#0f172a' : '#475569');
    if (language === 'he') {
      this.rtlCell(doc, label, x + width * 0.52, y, width * 0.48);
      this.rtlCell(doc, value, x, y, width * 0.48);
    } else {
      this.cell(doc, `${label}: ${value}`, x, y, width, 'right', language);
    }
    doc.y = y + (strong ? 18 : 15);
  }

  private addPageNumbers(
    doc: PDFKit.PDFDocument,
    language: DocumentLanguage,
  ): void {
    const range = doc.bufferedPageRange();
    for (let index = 0; index < range.count; index += 1) {
      doc.switchToPage(range.start + index);
      doc
        .font('Toplegen')
        .fontSize(8)
        .fillColor('#64748b')
        .text(
          language === 'he'
            ? `${index + 1}/${range.count}`
            : `${LABELS[language].page} ${index + 1}/${range.count}`,
          doc.page.margins.left,
          doc.page.height - doc.page.margins.bottom - 12,
          {
            width:
              doc.page.width - doc.page.margins.left - doc.page.margins.right,
            align: 'center',
            lineBreak: false,
          },
        );
    }
  }

  private cell(
    doc: PDFKit.PDFDocument,
    value: string,
    x: number,
    y: number,
    width: number,
    align: 'left' | 'center' | 'right',
    language: DocumentLanguage,
  ): void {
    if (language === 'he' && align !== 'center') {
      this.rtlCell(doc, value, x, y, width);
      return;
    }
    doc.text(value, x, y, {
      width,
      align,
      lineBreak: false,
      ellipsis: true,
    });
  }

  private columns(width: number): [number, number, number, number, number] {
    return [width * 0.07, width * 0.43, width * 0.14, width * 0.17, width * 0.19];
  }

  private rtlCell(
    doc: PDFKit.PDFDocument,
    value: string,
    x: number,
    y: number,
    width: number,
  ): void {
    if (!value) return;
    if (!/[\u0590-\u05ff\ufb1d-\ufb4f]/u.test(value)) {
      const isolatedValue = `\u200e${value}`;
      const valueWidth = Math.min(doc.widthOfString(isolatedValue), width);
      doc.text(isolatedValue, x + width - valueWidth, y, { lineBreak: false });
      return;
    }
    const levels = bidi.getEmbeddingLevels(value, 'rtl').levels;
    const runs: Array<{ text: string; rtl: boolean }> = [];
    let start = 0;
    for (let index = 1; index <= value.length; index += 1) {
      if (
        index === value.length ||
        (levels[index] ?? levels[start] ?? 1) % 2 !==
          (levels[start] ?? 1) % 2
      ) {
        runs.push({
          text: value.slice(start, index),
          rtl: (levels[start] ?? 1) % 2 === 1,
        });
        start = index;
      }
    }

    let cursor = x + width;
    for (const run of runs) {
      const parts = run.rtl
        ? run.text.match(/\S+\s*|\s+/gu) ?? [run.text]
        : [run.text];
      for (const part of parts) {
        if (!part) continue;
        const partWidth = doc.widthOfString(part);
        if (/^\s+$/.test(part)) {
          cursor = Math.max(x, cursor - partWidth);
          continue;
        }
        if (partWidth > cursor - x) {
          const remaining = cursor - x;
          if (remaining > 0) {
            doc.text(part, x, y, {
              width: remaining,
              lineBreak: false,
              ellipsis: true,
            });
          }
          return;
        }
        cursor -= partWidth;
        doc.text(part, cursor, y, { lineBreak: false });
      }
    }
  }

  private rtlBlock(
    doc: PDFKit.PDFDocument,
    value: string,
    x: number,
    y: number,
    width: number,
    lineHeight: number,
  ): void {
    const lines = this.wrapTextLines(doc, value, width);
    lines.forEach((line, index) => {
      this.rtlCell(doc, line, x, y + index * lineHeight, width);
    });
  }

  private rtlSegments(
    doc: PDFKit.PDFDocument,
    segments: string[],
    x: number,
    y: number,
    width: number,
  ): void {
    const separator = ' · ';
    const separatorWidth = doc.widthOfString(separator);
    let cursor = x + width;
    for (const [index, segment] of segments.entries()) {
      const segmentWidth = Math.min(doc.widthOfString(segment), cursor - x);
      if (segmentWidth <= 0) return;
      cursor -= segmentWidth;
      this.rtlCell(doc, segment, cursor, y, segmentWidth);
      if (index < segments.length - 1) {
        cursor -= separatorWidth;
        if (cursor < x) return;
        doc.text(separator, cursor, y, { lineBreak: false });
      }
    }
  }

  private wrapTextLines(
    doc: PDFKit.PDFDocument,
    value: string,
    width: number,
  ): string[] {
    const words = value.trim().split(/\s+/u).filter(Boolean);
    if (words.length === 0) return [''];
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && doc.widthOfString(candidate) > width) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
    return lines;
  }
}
