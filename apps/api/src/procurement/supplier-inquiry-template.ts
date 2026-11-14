import type { SupplierInquiryDeliveryLanguage } from './supplier-inquiry-delivery.types';

export const SUPPLIER_INQUIRY_TEMPLATE_VERSION = 'supplier-inquiry-email-v1';

export interface SupplierInquiryTemplateInput {
  language: SupplierInquiryDeliveryLanguage;
  inquiryNo: string;
  sourceReferenceNo: string;
  supplierName: string;
  senderCompanyName: string;
  deadlineAt: Date | null;
  userNote?: string | null;
  lines: Array<{
    lineNo: number;
    requestedText: string;
    quantity: number | string;
    uom: string;
    requestedDueDate: Date | null;
    supplierProductCode: string | null;
  }>;
}

export interface RenderedSupplierInquiryTemplate {
  language: SupplierInquiryDeliveryLanguage;
  templateVersion: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
}

const COPY = {
  en: {
    subject: 'Supplier inquiry',
    greeting: 'Hello',
    intro: 'Please quote the following items',
    deadline: 'Please reply by',
    line: 'Line',
    supplierCode: 'Supplier code',
    requiredDate: 'Required date',
    closing:
      'Please include price, currency, MOQ, quantity multiple, lead time and offer validity.',
    regards: 'Regards',
  },
  ru: {
    subject: 'Запрос поставщику',
    greeting: 'Здравствуйте',
    intro: 'Просим предоставить предложение по следующим позициям',
    deadline: 'Просим ответить до',
    line: 'Позиция',
    supplierCode: 'Код поставщика',
    requiredDate: 'Требуемая дата',
    closing:
      'Укажите цену, валюту, MOQ, кратность, срок поставки и срок действия предложения.',
    regards: 'С уважением',
  },
  he: {
    subject: 'בקשת הצעת מחיר מספק',
    greeting: 'שלום',
    intro: 'נבקש הצעת מחיר עבור הפריטים הבאים',
    deadline: 'נא להשיב עד',
    line: 'שורה',
    supplierCode: 'קוד ספק',
    requiredDate: 'תאריך נדרש',
    closing: 'נא לציין מחיר, מטבע, MOQ, מכפלת כמות, זמן אספקה ותוקף ההצעה.',
    regards: 'בברכה',
  },
} as const;

export function renderSupplierInquiryTemplate(
  input: SupplierInquiryTemplateInput,
): RenderedSupplierInquiryTemplate {
  const copy = COPY[input.language];
  const subject = `${copy.subject} ${input.inquiryNo} / ${input.sourceReferenceNo} [ref:${input.inquiryNo}]`;
  const lines = input.lines.map((line) => {
    const attributes = [
      line.supplierProductCode
        ? `${copy.supplierCode}: ${line.supplierProductCode}`
        : null,
      line.requestedDueDate
        ? `${copy.requiredDate}: ${formatDate(line.requestedDueDate, input.language)}`
        : null,
    ].filter(Boolean);
    return `${copy.line} ${line.lineNo}: ${line.requestedText} — ${line.quantity} ${line.uom}${attributes.length ? ` (${attributes.join('; ')})` : ''}`;
  });
  const paragraphs = [
    `${copy.greeting},`,
    `${copy.intro}:`,
    ...lines,
    input.deadlineAt
      ? `${copy.deadline}: ${formatDate(input.deadlineAt, input.language)}.`
      : null,
    input.userNote?.trim() || null,
    copy.closing,
    `${copy.regards},\n${input.senderCompanyName}`,
  ].filter((value): value is string => Boolean(value));
  const bodyText = paragraphs.join('\n\n');
  const direction = input.language === 'he' ? 'rtl' : 'ltr';
  const bodyHtml = `<div dir="${direction}">${paragraphs
    .map(
      (paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`,
    )
    .join('')}</div>`;
  return {
    language: input.language,
    templateVersion: SUPPLIER_INQUIRY_TEMPLATE_VERSION,
    subject,
    bodyText,
    bodyHtml,
  };
}

function formatDate(
  value: Date,
  language: SupplierInquiryDeliveryLanguage,
): string {
  const locale =
    language === 'ru' ? 'ru-RU' : language === 'he' ? 'he-IL' : 'en-GB';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(value);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const replacement: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return replacement[character] ?? character;
  });
}
