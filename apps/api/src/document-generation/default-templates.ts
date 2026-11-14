import type { DocumentLanguage, DocumentType } from './document-generation.types';

function getFontImport(font: string): string {
  const imports: Record<string, string> = {
    'inter': "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');",
    'roboto': "@import url('https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap');",
    'open-sans': "@import url('https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;600;700&display=swap');",
    'lato': "@import url('https://fonts.googleapis.com/css2?family=Lato:wght@400;700&display=swap');",
  };
  return imports[font] ?? imports['inter']!;
}

function getFontFamily(font: string): string {
  const families: Record<string, string> = {
    'inter': 'Inter, Arial, sans-serif',
    'roboto': 'Roboto, Arial, sans-serif',
    'open-sans': "'Open Sans', Arial, sans-serif",
    'lato': 'Lato, Arial, sans-serif',
  };
  return families[font] ?? families['inter']!;
}

function sanitizeCssValue(value: string): string {
  return value.replace(/[^a-zA-Z0-9#.,() _-]/g, '');
}

export function buildBaseStyles(accentColor: string, font: string): string {
  const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(accentColor.trim()) ? accentColor.trim() : '#0f172a';
  const fontImport = getFontImport(font);
  const fontFamily = sanitizeCssValue(getFontFamily(font));
  return `
  ${fontImport}
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: ${fontFamily}; font-size: 13px; color: #1e293b; background: #fff; padding: 32px 40px; }
  h1 { font-size: 22px; font-weight: 700; letter-spacing: -0.03em; margin-bottom: 2px; }
  h2 { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.12em; color: #64748b; margin-bottom: 12px; }
  .doc-header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid ${safeColor}; padding-bottom: 20px; margin-bottom: 24px; }
  .doc-header-left h1 { color: ${safeColor}; }
  .doc-header-left .doc-no { font-size: 13px; color: #64748b; margin-top: 4px; }
  .doc-header-right { text-align: right; font-size: 12px; color: #475569; line-height: 1.7; }
  .doc-header-right .company-name { font-weight: 700; font-size: 14px; color: ${safeColor}; }
  .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 24px; }
  .meta-block { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; }
  .meta-block p { font-size: 12px; color: #64748b; margin-bottom: 2px; }
  .meta-block strong { font-size: 13px; color: ${safeColor}; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
  thead th { background: ${safeColor}; color: #fff; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; padding: 10px 12px; text-align: left; }
  thead th:last-child, thead th:nth-child(3), thead th:nth-child(4) { text-align: right; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  tbody td { padding: 9px 12px; border-bottom: 1px solid #e2e8f0; font-size: 12px; vertical-align: top; }
  tbody td:last-child, tbody td:nth-child(3), tbody td:nth-child(4) { text-align: right; white-space: nowrap; }
  .totals { display: flex; justify-content: flex-end; margin-bottom: 24px; }
  .totals-block { min-width: 260px; }
  .totals-row { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #e2e8f0; font-size: 12px; }
  .totals-row.grand { font-weight: 700; font-size: 14px; border-bottom: none; padding-top: 8px; color: ${safeColor}; }
  .notes-block { background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 10px; padding: 14px 16px; margin-bottom: 24px; font-size: 12px; color: #0c4a6e; line-height: 1.6; }
  .footer { border-top: 1px solid #e2e8f0; padding-top: 16px; display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 8px; }
  .sig-block p { font-size: 11px; color: #64748b; margin-bottom: 24px; }
  .sig-line { border-top: 1px solid #94a3b8; padding-top: 4px; font-size: 11px; color: #64748b; }
  @media print { body { padding: 20px 28px; } }
`;
}

export const QUOTATION_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>КП {{quotationNo}}/R{{revisionNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ</h1>
    <p class="doc-no">№ {{quotationNo}} / Ред. {{revisionNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>ИНН: {{ourCompany.taxId}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>Кому</p>
    <strong>{{customer.name}}</strong><dl>{{#each transactionParticipants}}<dt>{{label}}</dt><dd>{{value}}</dd>{{/each}}</dl>
  </div>
  <div class="meta-block">
    <p>В ответ на запрос</p>
    <strong>{{rfqNo}}</strong>
  </div>
  <div class="meta-block">
    <p>Действительно до</p>
    <strong>{{validUntil}}</strong>
  </div>
  <div class="meta-block">
    <p>Условия оплаты</p>
    <strong>{{paymentTerms}}</strong>
  </div>
  <div class="meta-block">
    <p>Условия поставки (Инкотермс)</p>
    <strong>{{incoterm}}</strong>
  </div>
  <div class="meta-block">
    <p>Валюта</p>
    <strong>{{currencyCode}}</strong>
  </div>
</div>

<h2>Позиции предложения</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Наименование / Описание</th>
      <th style="width:70px">Кол-во</th>
      <th style="width:50px">Ед.</th>
      <th style="width:100px">Цена</th>
      <th style="width:110px">Сумма</th>
    </tr>
  </thead>
  <tbody>
    {{#if layoutRows}}
    {{#each layoutRows}}
    {{#if isProduct}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{else}}
    {{#if isSection}}
    <tr><td colspan="6" style="font-weight:700;background:#eef3ff;color:#1f56e6">{{text}}</td></tr>
    {{else}}
    <tr><td colspan="6" style="background:#fafbfc;color:#374151;font-style:italic">{{text}}</td></tr>
    {{/if}}
    {{/if}}
    {{/each}}
    {{else}}
    {{#each lines}}
    <tr><td>{{lineNo}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td><td>{{unitPrice}}</td><td>{{lineTotal}}</td></tr>
    {{/each}}
    {{/if}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row"><span>Итого (без НДС)</span><span>{{subtotalDisplay}}</span></div>
    {{#if quotationVatDisplay}}<div class="totals-row"><span>{{quotationVatLabel}}</span><span>{{quotationVatDisplay}}</span></div>{{/if}}
    {{#if grandTotalDisplay}}<div class="totals-row grand"><span>ИТОГО К ОПЛАТЕ</span><span>{{grandTotalDisplay}}</span></div>{{/if}}
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>Примечания:</strong> {{notes}}</div>
{{/if}}

{{#if ourCompany.bankDetails}}
<div class="notes-block" style="background:#f0fdf4;border-color:#bbf7d0;color:#14532d"><strong>Банковские реквизиты:</strong><br>{{ourCompany.bankDetails}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>От поставщика ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Подпись / Дата</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Согласовано ({{customer.name}})</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
</div>
</body></html>`;

export const QUOTATION_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Quotation {{quotationNo}}/R{{revisionNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>COMMERCIAL QUOTATION</h1>
    <p class="doc-no">No. {{quotationNo}} / Rev. {{revisionNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>Tax ID: {{ourCompany.taxId}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>To</p>
    <strong>{{customer.name}}</strong><dl>{{#each transactionParticipants}}<dt>{{label}}</dt><dd>{{value}}</dd>{{/each}}</dl>
  </div>
  <div class="meta-block">
    <p>In response to</p>
    <strong>{{rfqNo}}</strong>
  </div>
  <div class="meta-block">
    <p>Valid until</p>
    <strong>{{validUntil}}</strong>
  </div>
  <div class="meta-block">
    <p>Payment terms</p>
    <strong>{{paymentTerms}}</strong>
  </div>
  <div class="meta-block">
    <p>Delivery terms (Incoterms)</p>
    <strong>{{incoterm}}</strong>
  </div>
  <div class="meta-block">
    <p>Currency</p>
    <strong>{{currencyCode}}</strong>
  </div>
</div>

<h2>Line Items</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Description</th>
      <th style="width:70px">Qty</th>
      <th style="width:50px">UoM</th>
      <th style="width:100px">Unit Price</th>
      <th style="width:110px">Line Total</th>
    </tr>
  </thead>
  <tbody>
    {{#if layoutRows}}
    {{#each layoutRows}}
    {{#if isProduct}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{else}}
    {{#if isSection}}
    <tr><td colspan="6" style="font-weight:700;background:#eef3ff;color:#1f56e6">{{text}}</td></tr>
    {{else}}
    <tr><td colspan="6" style="background:#fafbfc;color:#374151;font-style:italic">{{text}}</td></tr>
    {{/if}}
    {{/if}}
    {{/each}}
    {{else}}
    {{#each lines}}
    <tr><td>{{lineNo}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td><td>{{unitPrice}}</td><td>{{lineTotal}}</td></tr>
    {{/each}}
    {{/if}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row"><span>Subtotal (excl. VAT)</span><span>{{subtotalDisplay}}</span></div>
    {{#if quotationVatDisplay}}<div class="totals-row"><span>{{quotationVatLabel}}</span><span>{{quotationVatDisplay}}</span></div>{{/if}}
    {{#if grandTotalDisplay}}<div class="totals-row grand"><span>TOTAL DUE</span><span>{{grandTotalDisplay}}</span></div>{{/if}}
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>Notes:</strong> {{notes}}</div>
{{/if}}

{{#if ourCompany.bankDetails}}
<div class="notes-block" style="background:#f0fdf4;border-color:#bbf7d0;color:#14532d"><strong>Bank details:</strong><br>{{ourCompany.bankDetails}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>Seller ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Signature / Date</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Accepted by ({{customer.name}})</p>
    <div class="sig-line">Signature / Date</div>
  </div>
</div>
</body></html>`;

export const QUOTATION_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>הצעת מחיר {{quotationNo}}/R{{revisionNo}}</title>
<style>{{{brandingStyles}}}
  body { direction: rtl; text-align: right; }
  .doc-header { flex-direction: row-reverse; }
  .doc-header-right { text-align: left; }
  thead th:last-child, thead th:nth-child(3), thead th:nth-child(4) { text-align: left; }
  tbody td:last-child, tbody td:nth-child(3), tbody td:nth-child(4) { text-align: left; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>הצעת מחיר מסחרית</h1>
    <p class="doc-no">מס׳ {{quotationNo}} / גרסה {{revisionNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>ח.פ.: {{ourCompany.taxId}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>לכבוד</p>
    <strong>{{customer.name}}</strong><dl>{{#each transactionParticipants}}<dt>{{label}}</dt><dd>{{value}}</dd>{{/each}}</dl>
  </div>
  <div class="meta-block">
    <p>בתגובה לבקשה</p>
    <strong>{{rfqNo}}</strong>
  </div>
  <div class="meta-block">
    <p>בתוקף עד</p>
    <strong>{{validUntil}}</strong>
  </div>
  <div class="meta-block">
    <p>תנאי תשלום</p>
    <strong>{{paymentTerms}}</strong>
  </div>
  <div class="meta-block">
    <p>תנאי אספקה (אינקוטרמס)</p>
    <strong>{{incoterm}}</strong>
  </div>
  <div class="meta-block">
    <p>מטבע</p>
    <strong>{{currencyCode}}</strong>
  </div>
</div>

<h2>פריטי ההצעה</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>תיאור</th>
      <th style="width:70px">כמות</th>
      <th style="width:50px">יחידה</th>
      <th style="width:100px">מחיר ליחידה</th>
      <th style="width:110px">סה״כ שורה</th>
    </tr>
  </thead>
  <tbody>
    {{#if layoutRows}}
    {{#each layoutRows}}
    {{#if isProduct}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{else}}
    {{#if isSection}}
    <tr><td colspan="6" style="font-weight:700;background:#eef3ff;color:#1f56e6">{{text}}</td></tr>
    {{else}}
    <tr><td colspan="6" style="background:#fafbfc;color:#374151;font-style:italic">{{text}}</td></tr>
    {{/if}}
    {{/if}}
    {{/each}}
    {{else}}
    {{#each lines}}
    <tr><td>{{lineNo}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td><td>{{unitPrice}}</td><td>{{lineTotal}}</td></tr>
    {{/each}}
    {{/if}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row"><span>סכום ביניים (ללא מע"מ)</span><span>{{subtotalDisplay}}</span></div>
    {{#if quotationVatDisplay}}<div class="totals-row"><span>{{quotationVatLabel}}</span><span>{{quotationVatDisplay}}</span></div>{{/if}}
    {{#if grandTotalDisplay}}<div class="totals-row grand"><span>סה״כ לתשלום</span><span>{{grandTotalDisplay}}</span></div>{{/if}}
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>הערות:</strong> {{notes}}</div>
{{/if}}

{{#if ourCompany.bankDetails}}
<div class="notes-block" style="background:#f0fdf4;border-color:#bbf7d0;color:#14532d"><strong>פרטי בנק:</strong><br>{{ourCompany.bankDetails}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>הספק ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">חתימה / תאריך</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>אושר על ידי ({{customer.name}})</p>
    <div class="sig-line">חתימה / תאריך</div>
  </div>
</div>
</body></html>`;

export const SPECIFICATION_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>Спецификация {{quotationNo}}/R{{revisionNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>СПЕЦИФИКАЦИЯ</h1>
    <p class="doc-no">к КП № {{quotationNo}} / Ред. {{revisionNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    <p>{{ourCompany.address}}</p>
    <p>{{ourCompany.email}}</p>
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>Покупатель</p><strong>{{customer.name}}</strong></div>
  <div class="meta-block"><p>Поставщик</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>Дата</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>Условия поставки</p><strong>{{incoterm}}</strong></div>
</div>

<h2>Перечень товаров</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Наименование товара</th>
      <th style="width:70px">Кол-во</th>
      <th style="width:50px">Ед.</th>
      <th style="width:100px">Цена за ед.</th>
      <th style="width:110px">Сумма</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{currencyCode}} {{unitPrice}}</td>
      <td>{{currencyCode}} {{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row grand"><span>ИТОГО</span><span>{{currencyCode}} {{totalAmount}}</span></div>
  </div>
</div>

<div class="footer">
  <div class="sig-block">
    <p>Поставщик</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">______________________ / {{date}}</div>{{/if}}
  </div>
  <div class="sig-block"><p>Покупатель</p><div class="sig-line">______________________ / ____________</div></div>
</div>
</body></html>`;

export const SPECIFICATION_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Specification {{quotationNo}}/R{{revisionNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>SPECIFICATION</h1>
    <p class="doc-no">to Quotation No. {{quotationNo}} / Rev. {{revisionNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    <p>{{ourCompany.address}}</p>
    <p>{{ourCompany.email}}</p>
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>Buyer</p><strong>{{customer.name}}</strong></div>
  <div class="meta-block"><p>Seller</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>Date</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>Delivery terms</p><strong>{{incoterm}}</strong></div>
</div>

<h2>Item List</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Item Description</th>
      <th style="width:70px">Qty</th>
      <th style="width:50px">UoM</th>
      <th style="width:100px">Unit Price</th>
      <th style="width:110px">Total</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{currencyCode}} {{unitPrice}}</td>
      <td>{{currencyCode}} {{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row grand"><span>TOTAL</span><span>{{currencyCode}} {{totalAmount}}</span></div>
  </div>
</div>

<div class="footer">
  <div class="sig-block">
    <p>Seller</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">______________________ / {{date}}</div>{{/if}}
  </div>
  <div class="sig-block"><p>Buyer</p><div class="sig-line">______________________ / ____________</div></div>
</div>
</body></html>`;

export const SPECIFICATION_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>מפרט {{quotationNo}}/R{{revisionNo}}</title>
<style>{{{brandingStyles}}} body{direction:rtl;text-align:right;}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>מפרט טכני</h1>
    <p class="doc-no">להצעת מחיר מס׳ {{quotationNo}} / גרסה {{revisionNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    <p>{{ourCompany.address}}</p>
    <p>{{ourCompany.email}}</p>
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>קונה</p><strong>{{customer.name}}</strong></div>
  <div class="meta-block"><p>מוכר</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>תאריך</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>תנאי אספקה</p><strong>{{incoterm}}</strong></div>
</div>

<h2>רשימת פריטים</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>תיאור הפריט</th>
      <th style="width:70px">כמות</th>
      <th style="width:50px">יחידה</th>
      <th style="width:100px">מחיר ליחידה</th>
      <th style="width:110px">סה״כ</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}} {{currencyCode}}</td>
      <td>{{lineTotal}} {{currencyCode}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row grand"><span>סה״כ</span><span>{{totalAmount}} {{currencyCode}}</span></div>
  </div>
</div>

<div class="footer">
  <div class="sig-block">
    <p>מוכר</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">______________________ / {{date}}</div>{{/if}}
  </div>
  <div class="sig-block"><p>קונה</p><div class="sig-line">______________________ / ____________</div></div>
</div>
</body></html>`;

export const SALES_ORDER_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>Заказ {{orderNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>ПОДТВЕРЖДЕНИЕ ЗАКАЗА</h1>
    <p class="doc-no">№ {{orderNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>ИНН: {{ourCompany.taxId}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>Покупатель</p>
    <strong>{{customer.name}}</strong><dl>{{#each transactionParticipants}}<dt>{{label}}</dt><dd>{{value}}</dd>{{/each}}</dl>
  </div>
  <div class="meta-block">
    <p>На основании запроса</p>
    <strong>{{rfqNo}}</strong>
  </div>
  <div class="meta-block">
    <p>Условия оплаты</p>
    <strong>{{paymentTerms}}</strong>
  </div>
  <div class="meta-block">
    <p>Условия поставки (Инкотермс)</p>
    <strong>{{incoterm}}</strong>
  </div>
  <div class="meta-block">
    <p>Валюта</p>
    <strong>{{currencyCode}}</strong>
  </div>
  <div class="meta-block">
    <p>Коммерческое предложение</p>
    <strong>{{quotationNo}}</strong>
  </div>
</div>

<h2>Позиции заказа</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Наименование / Описание</th>
      <th style="width:70px">Кол-во</th>
      <th style="width:50px">Ед.</th>
      <th style="width:100px">Цена</th>
      <th style="width:110px">Сумма</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row grand"><span>ИТОГО</span><span>{{currencyCode}} {{totalAmount}}</span></div>
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>Примечания:</strong> {{notes}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>Поставщик ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Подпись / Дата</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Покупатель ({{customer.name}})</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
</div>
</body></html>`;

export const SALES_ORDER_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Order {{orderNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>SALES ORDER CONFIRMATION</h1>
    <p class="doc-no">No. {{orderNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>Tax ID: {{ourCompany.taxId}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>Customer</p>
    <strong>{{customer.name}}</strong><dl>{{#each transactionParticipants}}<dt>{{label}}</dt><dd>{{value}}</dd>{{/each}}</dl>
  </div>
  <div class="meta-block">
    <p>Based on RFQ</p>
    <strong>{{rfqNo}}</strong>
  </div>
  <div class="meta-block">
    <p>Payment terms</p>
    <strong>{{paymentTerms}}</strong>
  </div>
  <div class="meta-block">
    <p>Delivery terms (Incoterms)</p>
    <strong>{{incoterm}}</strong>
  </div>
  <div class="meta-block">
    <p>Currency</p>
    <strong>{{currencyCode}}</strong>
  </div>
  <div class="meta-block">
    <p>Quotation ref.</p>
    <strong>{{quotationNo}}</strong>
  </div>
</div>

<h2>Order Lines</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Description</th>
      <th style="width:70px">Qty</th>
      <th style="width:50px">UoM</th>
      <th style="width:100px">Unit Price</th>
      <th style="width:110px">Line Total</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row grand"><span>TOTAL</span><span>{{currencyCode}} {{totalAmount}}</span></div>
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>Notes:</strong> {{notes}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>Seller ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Signature / Date</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Buyer ({{customer.name}})</p>
    <div class="sig-line">Signature / Date</div>
  </div>
</div>
</body></html>`;

export const SALES_ORDER_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>הזמנה {{orderNo}}</title>
<style>{{{brandingStyles}}}
  body { direction: rtl; text-align: right; }
  .doc-header { flex-direction: row-reverse; }
  .doc-header-right { text-align: left; }
  thead th:last-child, thead th:nth-child(3), thead th:nth-child(4) { text-align: left; }
  tbody td:last-child, tbody td:nth-child(3), tbody td:nth-child(4) { text-align: left; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>אישור הזמנת מכירה</h1>
    <p class="doc-no">מס׳ {{orderNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>ח.פ.: {{ourCompany.taxId}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>לקוח</p>
    <strong>{{customer.name}}</strong><dl>{{#each transactionParticipants}}<dt>{{label}}</dt><dd>{{value}}</dd>{{/each}}</dl>
  </div>
  <div class="meta-block">
    <p>על בסיס בקשה</p>
    <strong>{{rfqNo}}</strong>
  </div>
  <div class="meta-block">
    <p>תנאי תשלום</p>
    <strong>{{paymentTerms}}</strong>
  </div>
  <div class="meta-block">
    <p>תנאי אספקה (אינקוטרמס)</p>
    <strong>{{incoterm}}</strong>
  </div>
  <div class="meta-block">
    <p>מטבע</p>
    <strong>{{currencyCode}}</strong>
  </div>
  <div class="meta-block">
    <p>הצעת מחיר</p>
    <strong>{{quotationNo}}</strong>
  </div>
</div>

<h2>פריטי ההזמנה</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>תיאור</th>
      <th style="width:70px">כמות</th>
      <th style="width:50px">יחידה</th>
      <th style="width:100px">מחיר ליחידה</th>
      <th style="width:110px">סה״כ שורה</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row grand"><span>סה״כ</span><span>{{totalAmount}} {{currencyCode}}</span></div>
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>הערות:</strong> {{notes}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>ספק ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">חתימה / תאריך</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>לקוח ({{customer.name}})</p>
    <div class="sig-line">חתימה / תאריך</div>
  </div>
</div>
</body></html>`;

export const SHIPMENT_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>Отгрузка {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .load-block { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  .load-title { font-weight: 600; font-size: 13px; color: #0f172a; margin-bottom: 8px; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>УВЕДОМЛЕНИЕ ОБ ОТГРУЗКЕ</h1>
    <p class="doc-no">№ {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>Получатель</p>
    <strong>{{customer.name}}</strong>
  </div>
  <div class="meta-block">
    <p>Заказ покупателя</p>
    <strong>{{linkedOrderNo}}</strong>
  </div>
  <div class="meta-block">
    <p>Вид транспорта</p>
    <strong>{{mode}}</strong>
  </div>
  <div class="meta-block">
    <p>Перевозчик</p>
    <strong>{{carrierName}}</strong>
  </div>
  <div class="meta-block">
    <p>Откуда</p>
    <strong>{{fromLocation}}</strong>
  </div>
  <div class="meta-block">
    <p>Куда</p>
    <strong>{{toLocation}}</strong>
  </div>
  {{#if eta}}
  <div class="meta-block">
    <p>Плановая дата доставки (ETA)</p>
    <strong>{{eta}}</strong>
  </div>
  {{/if}}
</div>

<h2>Состав отгрузки</h2>
{{#each loads}}
<div class="load-block">
  <div class="load-title">Партия: {{loadRef}}</div>
  <table>
    <thead>
      <tr>
        <th>Наименование</th>
        <th style="width:80px">Кол-во</th>
        <th style="width:60px">Ед.</th>
      </tr>
    </thead>
    <tbody>
      {{#each lines}}
      <tr>
        <td>{{description}}</td>
        <td>{{quantity}}</td>
        <td>{{uom}}</td>
      </tr>
      {{/each}}
    </tbody>
  </table>
</div>
{{/each}}

<div class="footer">
  <div class="sig-block">
    <p>Отправитель ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Подпись / Дата</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Получатель ({{customer.name}})</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
</div>
</body></html>`;

export const SHIPMENT_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Shipment {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .load-block { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  .load-title { font-weight: 600; font-size: 13px; color: #0f172a; margin-bottom: 8px; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>SHIPMENT NOTICE</h1>
    <p class="doc-no">No. {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>Consignee</p>
    <strong>{{customer.name}}</strong>
  </div>
  <div class="meta-block">
    <p>Sales order</p>
    <strong>{{linkedOrderNo}}</strong>
  </div>
  <div class="meta-block">
    <p>Transport mode</p>
    <strong>{{mode}}</strong>
  </div>
  <div class="meta-block">
    <p>Carrier</p>
    <strong>{{carrierName}}</strong>
  </div>
  <div class="meta-block">
    <p>From</p>
    <strong>{{fromLocation}}</strong>
  </div>
  <div class="meta-block">
    <p>To</p>
    <strong>{{toLocation}}</strong>
  </div>
  {{#if eta}}
  <div class="meta-block">
    <p>Estimated arrival (ETA)</p>
    <strong>{{eta}}</strong>
  </div>
  {{/if}}
</div>

<h2>Load Details</h2>
{{#each loads}}
<div class="load-block">
  <div class="load-title">Load: {{loadRef}}</div>
  <table>
    <thead>
      <tr>
        <th>Description</th>
        <th style="width:80px">Qty</th>
        <th style="width:60px">UoM</th>
      </tr>
    </thead>
    <tbody>
      {{#each lines}}
      <tr>
        <td>{{description}}</td>
        <td>{{quantity}}</td>
        <td>{{uom}}</td>
      </tr>
      {{/each}}
    </tbody>
  </table>
</div>
{{/each}}

<div class="footer">
  <div class="sig-block">
    <p>Shipper ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Signature / Date</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Consignee ({{customer.name}})</p>
    <div class="sig-line">Signature / Date</div>
  </div>
</div>
</body></html>`;

export const SHIPMENT_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>משלוח {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  body { direction: rtl; text-align: right; }
  .doc-header { flex-direction: row-reverse; }
  .doc-header-right { text-align: left; }
  .load-block { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  .load-title { font-weight: 600; font-size: 13px; color: #0f172a; margin-bottom: 8px; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>הודעת משלוח</h1>
    <p class="doc-no">מס׳ {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.phone}}<p>{{ourCompany.phone}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block">
    <p>מקבל</p>
    <strong>{{customer.name}}</strong>
  </div>
  <div class="meta-block">
    <p>הזמנת מכירה</p>
    <strong>{{linkedOrderNo}}</strong>
  </div>
  <div class="meta-block">
    <p>אמצעי תחבורה</p>
    <strong>{{mode}}</strong>
  </div>
  <div class="meta-block">
    <p>מוביל</p>
    <strong>{{carrierName}}</strong>
  </div>
  <div class="meta-block">
    <p>מאיפה</p>
    <strong>{{fromLocation}}</strong>
  </div>
  <div class="meta-block">
    <p>לאיפה</p>
    <strong>{{toLocation}}</strong>
  </div>
  {{#if eta}}
  <div class="meta-block">
    <p>תאריך הגעה משוער (ETA)</p>
    <strong>{{eta}}</strong>
  </div>
  {{/if}}
</div>

<h2>פרטי המטענים</h2>
{{#each loads}}
<div class="load-block">
  <div class="load-title">מטען: {{loadRef}}</div>
  <table>
    <thead>
      <tr>
        <th>תיאור</th>
        <th style="width:80px">כמות</th>
        <th style="width:60px">יחידה</th>
      </tr>
    </thead>
    <tbody>
      {{#each lines}}
      <tr>
        <td>{{description}}</td>
        <td>{{quantity}}</td>
        <td>{{uom}}</td>
      </tr>
      {{/each}}
    </tbody>
  </table>
</div>
{{/each}}

<div class="footer">
  <div class="sig-block">
    <p>שולח ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">חתימה / תאריך</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>מקבל ({{customer.name}})</p>
    <div class="sig-line">חתימה / תאריך</div>
  </div>
</div>
</body></html>`;

export const INVOICE_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>Счёт {{quotationNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>СЧЁТ НА ОПЛАТУ</h1>
    <p class="doc-no">№ {{quotationNo}} · {{date}}</p>
    <p class="doc-no" style="margin-top:4px;font-size:11px;color:#94a3b8">Не является фискальным документом</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    <p>{{ourCompany.address}}</p>
    <p>{{ourCompany.phone}}</p>
    <p>{{ourCompany.email}}</p>
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>Плательщик</p><strong>{{customer.name}}</strong></div>
  <div class="meta-block"><p>Поставщик</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>Дата выставления</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>Условия оплаты</p><strong>{{paymentTerms}}</strong></div>
</div>

<h2>Позиции</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Наименование</th>
      <th style="width:70px">Кол-во</th>
      <th style="width:50px">Ед.</th>
      <th style="width:100px">Цена</th>
      <th style="width:110px">Сумма</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{description}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="totals">
  <div class="totals-block">
    <div class="totals-row"><span>Сумма без НДС</span><span>{{currencyCode}} {{subtotal}}</span></div>
    {{#if hasVat}}
    <div class="totals-row"><span>{{vatLabel}}</span><span>{{currencyCode}} {{vatAmount}}</span></div>
    {{/if}}
    <div class="totals-row grand"><span>ИТОГО К ОПЛАТЕ</span><span>{{currencyCode}} {{grandTotal}}</span></div>
  </div>
</div>

{{#if notes}}
<div class="notes-block"><strong>Примечания:</strong> {{notes}}</div>
{{/if}}

<div class="footer">
  <div class="sig-block">
    <p>Выставил</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">______________________ / {{date}}</div>{{/if}}
  </div>
  <div class="sig-block"><p>Реквизиты для оплаты</p><div class="sig-line">{{ourCompany.name}}</div></div>
</div>
</body></html>`;

// ─────────────────────────────────────────────────────────────────────────────
// CMR — Convention on the Contract for the International Carriage of Goods by Road
// ─────────────────────────────────────────────────────────────────────────────

export const CMR_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>CMR {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .cmr-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border: 2px solid #0f172a; margin-bottom: 20px; }
  .cmr-box { border: 1px solid #64748b; padding: 10px 12px; min-height: 60px; }
  .cmr-box-label { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-bottom: 4px; }
  .cmr-box-no { font-size: 9px; color: #94a3b8; float: right; }
  .cmr-box-value { font-size: 13px; color: #0f172a; font-weight: 500; }
  .cmr-full-row { grid-column: 1 / -1; }
  .cmr-subtitle { font-size: 10px; text-align: center; color: #64748b; margin-bottom: 20px; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>CMR</h1>
    <p class="doc-no">International Consignment Note · {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<p class="cmr-subtitle">Convention on the Contract for the International Carriage of Goods by Road (CMR), Geneva, 19 May 1956</p>

<div class="cmr-grid">
  <div class="cmr-box">
    <div class="cmr-box-label">1. Sender (name, address, country) <span class="cmr-box-no">Box 1</span></div>
    <div class="cmr-box-value">{{ourCompany.name}}<br>{{ourCompany.address}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">2. Consignee (name, address, country) <span class="cmr-box-no">Box 2</span></div>
    <div class="cmr-box-value">{{counterparty.legalName}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">3. Place and date of taking over goods <span class="cmr-box-no">Box 3</span></div>
    <div class="cmr-box-value">{{fromLocation}}<br>{{date}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">4. Place designated for delivery <span class="cmr-box-no">Box 4</span></div>
    <div class="cmr-box-value">{{toLocation}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">5. Documents attached <span class="cmr-box-no">Box 5</span></div>
    <div class="cmr-box-value">{{linkedOrderNo}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">6. Carrier's marks and numbers / No. of packages <span class="cmr-box-no">Box 6</span></div>
    <div class="cmr-box-value">{{trackingRef}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">16. Carrier (name, address, country) <span class="cmr-box-no">Box 16</span></div>
    <div class="cmr-box-value">{{carrierName}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">ETA</div>
    <div class="cmr-box-value">{{etaDate}}</div>
  </div>
  <div class="cmr-box cmr-full-row">
    <div class="cmr-box-label">15. Conditions agreed <span class="cmr-box-no">Box 15</span></div>
    <div class="cmr-box-value">{{mode}}</div>
  </div>
</div>

<h2>Goods description</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Description of goods</th>
      <th style="width:80px">Quantity</th>
      <th style="width:60px">UoM</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{productName}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>23. Signature and stamp of the sender</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Signature / Date</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>24. Signature and stamp of the carrier</p>
    <div class="sig-line">Signature / Date</div>
  </div>
  <div class="sig-block">
    <p>25. Signature and stamp of the consignee</p>
    <div class="sig-line">Signature / Date</div>
  </div>
</div>
</body></html>`;

export const CMR_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>CMR {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .cmr-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border: 2px solid #0f172a; margin-bottom: 20px; }
  .cmr-box { border: 1px solid #64748b; padding: 10px 12px; min-height: 60px; }
  .cmr-box-label { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-bottom: 4px; }
  .cmr-box-no { font-size: 9px; color: #94a3b8; float: right; }
  .cmr-box-value { font-size: 13px; color: #0f172a; font-weight: 500; }
  .cmr-full-row { grid-column: 1 / -1; }
  .cmr-subtitle { font-size: 10px; text-align: center; color: #64748b; margin-bottom: 20px; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>CMR</h1>
    <p class="doc-no">Международная товарно-транспортная накладная · {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<p class="cmr-subtitle">Конвенция о договоре международной дорожной перевозки грузов (КДПГ), Женева, 19 мая 1956 г.</p>

<div class="cmr-grid">
  <div class="cmr-box">
    <div class="cmr-box-label">1. Отправитель (наименование, адрес, страна) <span class="cmr-box-no">Графа 1</span></div>
    <div class="cmr-box-value">{{ourCompany.name}}<br>{{ourCompany.address}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">2. Получатель (наименование, адрес, страна) <span class="cmr-box-no">Графа 2</span></div>
    <div class="cmr-box-value">{{counterparty.legalName}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">3. Место и дата принятия груза <span class="cmr-box-no">Графа 3</span></div>
    <div class="cmr-box-value">{{fromLocation}}<br>{{date}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">4. Место доставки <span class="cmr-box-no">Графа 4</span></div>
    <div class="cmr-box-value">{{toLocation}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">5. Приложенные документы <span class="cmr-box-no">Графа 5</span></div>
    <div class="cmr-box-value">{{linkedOrderNo}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">6. Марки и номера перевозчика <span class="cmr-box-no">Графа 6</span></div>
    <div class="cmr-box-value">{{trackingRef}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">16. Перевозчик (наименование, адрес, страна) <span class="cmr-box-no">Графа 16</span></div>
    <div class="cmr-box-value">{{carrierName}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">Плановая дата доставки (ETA)</div>
    <div class="cmr-box-value">{{etaDate}}</div>
  </div>
  <div class="cmr-box cmr-full-row">
    <div class="cmr-box-label">15. Оговорки и замечания <span class="cmr-box-no">Графа 15</span></div>
    <div class="cmr-box-value">{{mode}}</div>
  </div>
</div>

<h2>Описание груза</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Наименование груза</th>
      <th style="width:80px">Кол-во</th>
      <th style="width:60px">Ед.</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{productName}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>23. Подпись и штамп отправителя</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Подпись / Дата</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>24. Подпись и штамп перевозчика</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
  <div class="sig-block">
    <p>25. Подпись и штамп получателя</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
</div>
</body></html>`;

export const CMR_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>CMR {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  body { direction: rtl; text-align: right; }
  .doc-header { flex-direction: row-reverse; }
  .doc-header-right { text-align: left; }
  .cmr-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border: 2px solid #0f172a; margin-bottom: 20px; }
  .cmr-box { border: 1px solid #64748b; padding: 10px 12px; min-height: 60px; }
  .cmr-box-label { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-bottom: 4px; }
  .cmr-box-no { font-size: 9px; color: #94a3b8; float: left; }
  .cmr-box-value { font-size: 13px; color: #0f172a; font-weight: 500; }
  .cmr-full-row { grid-column: 1 / -1; }
  .cmr-subtitle { font-size: 10px; text-align: center; color: #64748b; margin-bottom: 20px; }
  thead th:last-child, thead th:nth-child(3), thead th:nth-child(4) { text-align: left; }
  tbody td:last-child, tbody td:nth-child(3), tbody td:nth-child(4) { text-align: left; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>CMR</h1>
    <p class="doc-no">תעודת משלוח בינלאומית · {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<p class="cmr-subtitle">אמנה בדבר חוזה לשינוע בינלאומי של סחורות בדרך (CMR), ז׳נווה, 19 במאי 1956</p>

<div class="cmr-grid">
  <div class="cmr-box">
    <div class="cmr-box-label">1. שולח (שם, כתובת, מדינה) <span class="cmr-box-no">תיבה 1</span></div>
    <div class="cmr-box-value">{{ourCompany.name}}<br>{{ourCompany.address}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">2. נמען (שם, כתובת, מדינה) <span class="cmr-box-no">תיבה 2</span></div>
    <div class="cmr-box-value">{{counterparty.legalName}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">3. מקום ותאריך קבלת הסחורה <span class="cmr-box-no">תיבה 3</span></div>
    <div class="cmr-box-value">{{fromLocation}}<br>{{date}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">4. מקום המסירה <span class="cmr-box-no">תיבה 4</span></div>
    <div class="cmr-box-value">{{toLocation}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">5. מסמכים מצורפים <span class="cmr-box-no">תיבה 5</span></div>
    <div class="cmr-box-value">{{linkedOrderNo}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">6. סימנים ומספרי המוביל <span class="cmr-box-no">תיבה 6</span></div>
    <div class="cmr-box-value">{{trackingRef}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">16. מוביל (שם, כתובת, מדינה) <span class="cmr-box-no">תיבה 16</span></div>
    <div class="cmr-box-value">{{carrierName}}</div>
  </div>
  <div class="cmr-box">
    <div class="cmr-box-label">תאריך הגעה משוער (ETA)</div>
    <div class="cmr-box-value">{{etaDate}}</div>
  </div>
  <div class="cmr-box cmr-full-row">
    <div class="cmr-box-label">15. הסכמות מיוחדות <span class="cmr-box-no">תיבה 15</span></div>
    <div class="cmr-box-value">{{mode}}</div>
  </div>
</div>

<h2>פירוט הסחורה</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>תיאור הסחורה</th>
      <th style="width:80px">כמות</th>
      <th style="width:60px">יחידה</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{productName}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>23. חתימה וחותמת השולח</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">חתימה / תאריך</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>24. חתימה וחותמת המוביל</p>
    <div class="sig-line">חתימה / תאריך</div>
  </div>
  <div class="sig-block">
    <p>25. חתימה וחותמת הנמען</p>
    <div class="sig-line">חתימה / תאריך</div>
  </div>
</div>
</body></html>`;

// ─────────────────────────────────────────────────────────────────────────────
// Packing List (Упаковочный лист)
// ─────────────────────────────────────────────────────────────────────────────

export const PACKING_LIST_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Packing List {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  thead th:nth-child(5), thead th:nth-child(6), thead th:nth-child(7), thead th:nth-child(8) { text-align: right; }
  tbody td:nth-child(5), tbody td:nth-child(6), tbody td:nth-child(7), tbody td:nth-child(8) { text-align: right; white-space: nowrap; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>PACKING LIST</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>Seller</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>Buyer</p><strong>{{counterparty.legalName}}</strong></div>
  <div class="meta-block"><p>Shipment Ref.</p><strong>{{shipmentNo}}</strong></div>
  <div class="meta-block"><p>Tracking Ref.</p><strong>{{trackingRef}}</strong></div>
  <div class="meta-block"><p>Date</p><strong>{{date}}</strong></div>
  {{#if etaDate}}<div class="meta-block"><p>ETA</p><strong>{{etaDate}}</strong></div>{{/if}}
  <div class="meta-block"><p>From</p><strong>{{fromLocation}}</strong></div>
  <div class="meta-block"><p>To</p><strong>{{toLocation}}</strong></div>
</div>

<h2>Packing details</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Description</th>
      <th style="width:100px">Item Code</th>
      <th style="width:70px">Qty</th>
      <th style="width:50px">Unit</th>
      <th style="width:90px">Net Weight</th>
      <th style="width:90px">Gross Weight</th>
      <th style="width:100px">Dimensions</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{productName}}</td>
      <td>{{itemCode}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{netWeight}}</td>
      <td>{{grossWeight}}</td>
      <td>{{dimensions}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>Seller ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Signature / Date</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Buyer ({{counterparty.legalName}})</p>
    <div class="sig-line">Signature / Date</div>
  </div>
</div>
</body></html>`;

export const PACKING_LIST_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>Упаковочный лист {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  thead th:nth-child(5), thead th:nth-child(6), thead th:nth-child(7), thead th:nth-child(8) { text-align: right; }
  tbody td:nth-child(5), tbody td:nth-child(6), tbody td:nth-child(7), tbody td:nth-child(8) { text-align: right; white-space: nowrap; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>УПАКОВОЧНЫЙ ЛИСТ</h1>
    <p class="doc-no">№ {{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>Продавец</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>Покупатель</p><strong>{{counterparty.legalName}}</strong></div>
  <div class="meta-block"><p>Номер отгрузки</p><strong>{{shipmentNo}}</strong></div>
  <div class="meta-block"><p>Трек-номер</p><strong>{{trackingRef}}</strong></div>
  <div class="meta-block"><p>Дата</p><strong>{{date}}</strong></div>
  {{#if etaDate}}<div class="meta-block"><p>Плановая дата доставки (ETA)</p><strong>{{etaDate}}</strong></div>{{/if}}
  <div class="meta-block"><p>Откуда</p><strong>{{fromLocation}}</strong></div>
  <div class="meta-block"><p>Куда</p><strong>{{toLocation}}</strong></div>
</div>

<h2>Состав упаковки</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>Наименование</th>
      <th style="width:100px">Код товара</th>
      <th style="width:70px">Кол-во</th>
      <th style="width:50px">Ед.</th>
      <th style="width:90px">Вес нетто</th>
      <th style="width:90px">Вес брутто</th>
      <th style="width:100px">Габариты</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{productName}}</td>
      <td>{{itemCode}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{netWeight}}</td>
      <td>{{grossWeight}}</td>
      <td>{{dimensions}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>Продавец ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Подпись / Дата</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Покупатель ({{counterparty.legalName}})</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
</div>
</body></html>`;

export const PACKING_LIST_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>רשימת אריזה {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  body { direction: rtl; text-align: right; }
  .doc-header { flex-direction: row-reverse; }
  .doc-header-right { text-align: left; }
  thead th:nth-child(5), thead th:nth-child(6), thead th:nth-child(7), thead th:nth-child(8) { text-align: left; }
  tbody td:nth-child(5), tbody td:nth-child(6), tbody td:nth-child(7), tbody td:nth-child(8) { text-align: left; white-space: nowrap; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>רשימת אריזה</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="meta-block"><p>מוכר</p><strong>{{ourCompany.name}}</strong></div>
  <div class="meta-block"><p>קונה</p><strong>{{counterparty.legalName}}</strong></div>
  <div class="meta-block"><p>מס׳ משלוח</p><strong>{{shipmentNo}}</strong></div>
  <div class="meta-block"><p>מס׳ מעקב</p><strong>{{trackingRef}}</strong></div>
  <div class="meta-block"><p>תאריך</p><strong>{{date}}</strong></div>
  {{#if etaDate}}<div class="meta-block"><p>תאריך הגעה משוער (ETA)</p><strong>{{etaDate}}</strong></div>{{/if}}
  <div class="meta-block"><p>מ</p><strong>{{fromLocation}}</strong></div>
  <div class="meta-block"><p>אל</p><strong>{{toLocation}}</strong></div>
</div>

<h2>פרטי האריזה</h2>
<table>
  <thead>
    <tr>
      <th style="width:36px">#</th>
      <th>תיאור</th>
      <th style="width:100px">קוד פריט</th>
      <th style="width:70px">כמות</th>
      <th style="width:50px">יחידה</th>
      <th style="width:90px">משקל נטו</th>
      <th style="width:90px">משקל ברוטו</th>
      <th style="width:100px">מידות</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{productName}}</td>
      <td>{{itemCode}}</td>
      <td>{{quantity}}</td>
      <td>{{uom}}</td>
      <td>{{netWeight}}</td>
      <td>{{grossWeight}}</td>
      <td>{{dimensions}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>מוכר ({{ourCompany.name}})</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">חתימה / תאריך</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>קונה ({{counterparty.legalName}})</p>
    <div class="sig-line">חתימה / תאריך</div>
  </div>
</div>
</body></html>`;

// ─────────────────────────────────────────────────────────────────────────────
// Consignment Note / Товарная накладная (ТОРГ-12 style)
// ─────────────────────────────────────────────────────────────────────────────

export const CONSIGNMENT_NOTE_TEMPLATE_RU = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><title>Товарная накладная {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .org-block { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px; }
  .org-block p { font-size: 11px; color: #64748b; margin-bottom: 2px; }
  .org-block strong { font-size: 13px; color: #0f172a; }
  thead th:nth-child(5), thead th:nth-child(6), thead th:nth-child(7), thead th:nth-child(8), thead th:nth-child(9), thead th:nth-child(10) { text-align: right; }
  tbody td:nth-child(5), tbody td:nth-child(6), tbody td:nth-child(7), tbody td:nth-child(8), tbody td:nth-child(9), tbody td:nth-child(10) { text-align: right; white-space: nowrap; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>ТОВАРНАЯ НАКЛАДНАЯ</h1>
    <p class="doc-no">№ {{shipmentNo}} · {{date}}</p>
    <p class="doc-no" style="font-size:10px;color:#94a3b8">Форма ТОРГ-12</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>ИНН: {{ourCompany.taxId}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="org-block">
    <p>Поставщик (организация, адрес, телефон, ИНН)</p>
    <strong>{{ourCompany.name}}</strong>
    <p style="margin-top:4px">{{ourCompany.address}}</p>
    {{#if ourCompany.taxId}}<p>ИНН: {{ourCompany.taxId}}</p>{{/if}}
  </div>
  <div class="org-block">
    <p>Покупатель (организация, адрес, телефон)</p>
    <strong>{{counterparty.legalName}}</strong>
  </div>
  <div class="meta-block"><p>Номер документа</p><strong>{{shipmentNo}}</strong></div>
  <div class="meta-block"><p>Дата составления</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>Связанный заказ</p><strong>{{linkedOrderNo}}</strong></div>
  {{#if etaDate}}<div class="meta-block"><p>Плановая дата доставки</p><strong>{{etaDate}}</strong></div>{{/if}}
</div>

<h2>Перечень товаров</h2>
<table>
  <thead>
    <tr>
      <th style="width:28px">#</th>
      <th style="width:80px">Код</th>
      <th>Наименование товара</th>
      <th style="width:40px">Ед.</th>
      <th style="width:60px">Кол-во</th>
      <th style="width:80px">Цена</th>
      <th style="width:90px">Сумма без НДС</th>
      <th style="width:50px">НДС %</th>
      <th style="width:80px">Сумма НДС</th>
      <th style="width:90px">Итого</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{itemCode}}</td>
      <td>{{productName}}</td>
      <td>{{uom}}</td>
      <td>{{quantity}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
      <td>{{vatRate}}</td>
      <td>{{vatAmount}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>Отпустил</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Подпись / Дата</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Главный бухгалтер</p>
    <div class="sig-line">Подпись / Дата</div>
  </div>
  <div class="sig-block">
    <p>Груз получил ({{counterparty.legalName}})</p>
    <div class="sig-line">Подпись / Дата / Должность</div>
  </div>
</div>
</body></html>`;

export const CONSIGNMENT_NOTE_TEMPLATE_EN = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Consignment Note {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .org-block { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px; }
  .org-block p { font-size: 11px; color: #64748b; margin-bottom: 2px; }
  .org-block strong { font-size: 13px; color: #0f172a; }
  thead th:nth-child(5), thead th:nth-child(6), thead th:nth-child(7), thead th:nth-child(8), thead th:nth-child(9), thead th:nth-child(10) { text-align: right; }
  tbody td:nth-child(5), tbody td:nth-child(6), tbody td:nth-child(7), tbody td:nth-child(8), tbody td:nth-child(9), tbody td:nth-child(10) { text-align: right; white-space: nowrap; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>CONSIGNMENT NOTE</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>Tax ID: {{ourCompany.taxId}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="org-block">
    <p>Supplier (organisation, address, Tax ID)</p>
    <strong>{{ourCompany.name}}</strong>
    <p style="margin-top:4px">{{ourCompany.address}}</p>
    {{#if ourCompany.taxId}}<p>Tax ID: {{ourCompany.taxId}}</p>{{/if}}
  </div>
  <div class="org-block">
    <p>Buyer (organisation, address)</p>
    <strong>{{counterparty.legalName}}</strong>
  </div>
  <div class="meta-block"><p>Document No.</p><strong>{{shipmentNo}}</strong></div>
  <div class="meta-block"><p>Date</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>Linked order</p><strong>{{linkedOrderNo}}</strong></div>
  {{#if etaDate}}<div class="meta-block"><p>ETA</p><strong>{{etaDate}}</strong></div>{{/if}}
</div>

<h2>Goods</h2>
<table>
  <thead>
    <tr>
      <th style="width:28px">#</th>
      <th style="width:80px">Code</th>
      <th>Description</th>
      <th style="width:40px">UoM</th>
      <th style="width:60px">Qty</th>
      <th style="width:80px">Unit Price</th>
      <th style="width:90px">Amount excl. VAT</th>
      <th style="width:50px">VAT %</th>
      <th style="width:80px">VAT Amount</th>
      <th style="width:90px">Total</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{itemCode}}</td>
      <td>{{productName}}</td>
      <td>{{uom}}</td>
      <td>{{quantity}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
      <td>{{vatRate}}</td>
      <td>{{vatAmount}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>Issued by</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">Signature / Date</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>Goods received ({{counterparty.legalName}})</p>
    <div class="sig-line">Signature / Date / Title</div>
  </div>
</div>
</body></html>`;

export const CONSIGNMENT_NOTE_TEMPLATE_HE = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head><meta charset="UTF-8"><title>שטר מטען {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  body { direction: rtl; text-align: right; }
  .doc-header { flex-direction: row-reverse; }
  .doc-header-right { text-align: left; }
  .org-block { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px; }
  .org-block p { font-size: 11px; color: #64748b; margin-bottom: 2px; }
  .org-block strong { font-size: 13px; color: #0f172a; }
  thead th:nth-child(5), thead th:nth-child(6), thead th:nth-child(7), thead th:nth-child(8), thead th:nth-child(9), thead th:nth-child(10) { text-align: left; }
  tbody td:nth-child(5), tbody td:nth-child(6), tbody td:nth-child(7), tbody td:nth-child(8), tbody td:nth-child(9), tbody td:nth-child(10) { text-align: left; white-space: nowrap; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>שטר מטען</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
    {{#if ourCompany.taxId}}<p>ח.פ.: {{ourCompany.taxId}}</p>{{/if}}
    {{#if ourCompany.email}}<p>{{ourCompany.email}}</p>{{/if}}
  </div>
</div>

<div class="meta-grid">
  <div class="org-block">
    <p>ספק (שם, כתובת, מספר עוסק)</p>
    <strong>{{ourCompany.name}}</strong>
    <p style="margin-top:4px">{{ourCompany.address}}</p>
    {{#if ourCompany.taxId}}<p>ח.פ.: {{ourCompany.taxId}}</p>{{/if}}
  </div>
  <div class="org-block">
    <p>קונה (שם, כתובת)</p>
    <strong>{{counterparty.legalName}}</strong>
  </div>
  <div class="meta-block"><p>מס׳ מסמך</p><strong>{{shipmentNo}}</strong></div>
  <div class="meta-block"><p>תאריך</p><strong>{{date}}</strong></div>
  <div class="meta-block"><p>הזמנה מקושרת</p><strong>{{linkedOrderNo}}</strong></div>
  {{#if etaDate}}<div class="meta-block"><p>ETA</p><strong>{{etaDate}}</strong></div>{{/if}}
</div>

<h2>פירוט סחורה</h2>
<table>
  <thead>
    <tr>
      <th style="width:28px">#</th>
      <th style="width:80px">קוד</th>
      <th>תיאור</th>
      <th style="width:40px">יחידה</th>
      <th style="width:60px">כמות</th>
      <th style="width:80px">מחיר ליחידה</th>
      <th style="width:90px">סכום ללא מע״מ</th>
      <th style="width:50px">מע״מ %</th>
      <th style="width:80px">סכום מע״מ</th>
      <th style="width:90px">סה״כ</th>
    </tr>
  </thead>
  <tbody>
    {{#each lines}}
    <tr>
      <td>{{lineNo}}</td>
      <td>{{itemCode}}</td>
      <td>{{productName}}</td>
      <td>{{uom}}</td>
      <td>{{quantity}}</td>
      <td>{{unitPrice}}</td>
      <td>{{lineTotal}}</td>
      <td>{{vatRate}}</td>
      <td>{{vatAmount}}</td>
      <td>{{lineTotal}}</td>
    </tr>
    {{/each}}
  </tbody>
</table>

<div class="footer">
  <div class="sig-block">
    <p>הוצא על ידי</p>
    {{#if ourCompany.stampUrl}}<img src="{{ourCompany.stampUrl}}" alt="Stamp" style="max-height:80px; opacity:0.85;">{{/if}}
    {{#if ourCompany.signatoryName}}<p>{{ourCompany.signatoryTitle}}</p><div class="sig-line">{{ourCompany.signatoryName}}</div>{{else}}<div class="sig-line">חתימה / תאריך</div>{{/if}}
  </div>
  <div class="sig-block">
    <p>הסחורה התקבלה ({{counterparty.legalName}})</p>
    <div class="sig-line">חתימה / תאריך / תפקיד</div>
  </div>
</div>
</body></html>`;

export interface DefaultTemplate {
  documentType: DocumentType;
  language: DocumentLanguage;
  name: string;
  htmlContent: string;
}

const BOL_BODY = (lang: 'en' | 'ru' | 'he') => {
  const t = {
    en: { title: 'BILL OF LADING', shipper: 'Shipper', consignee: 'Consignee', carrier: 'Carrier / Vessel', vessel: 'Vessel', voyage: 'Voyage No.', portLoad: 'Port of Loading', portDischarge: 'Port of Discharge', container: 'Container No.', bl: 'B/L No.', desc: 'Description of Goods', qty: 'Qty', uom: 'UoM', tracking: 'Tracking Ref', eta: 'ETA', mode: 'Mode', docs: 'Attached documents' },
    ru: { title: 'КОНОСАМЕНТ (BILL OF LADING)', shipper: 'Грузоотправитель', consignee: 'Грузополучатель', carrier: 'Перевозчик / Судно', vessel: 'Судно', voyage: 'Рейс №', portLoad: 'Порт погрузки', portDischarge: 'Порт выгрузки', container: 'Контейнер №', bl: 'Коносамент №', desc: 'Описание груза', qty: 'Кол-во', uom: 'Ед.', tracking: 'Трек-номер', eta: 'ETA', mode: 'Вид перевозки', docs: 'Приложенные документы' },
    he: { title: 'שטר מטען ימי (BILL OF LADING)', shipper: 'שולח', consignee: 'נמען', carrier: 'מוביל / כלי שיט', vessel: 'כלי שיט', voyage: 'מס\' הפלגה', portLoad: 'נמל טעינה', portDischarge: 'נמל פריקה', container: 'מס\' מכולה', bl: 'מס\' שטר מטען', desc: 'תיאור הסחורה', qty: 'כמות', uom: 'יח\'', tracking: 'מעקב', eta: 'תאריך הגעה', mode: 'סוג', docs: 'מסמכים מצורפים' },
  }[lang];
  const dir = lang === 'he' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="UTF-8"><title>${t.title} {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .bol-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border: 2px solid #0f172a; margin-bottom: 20px; }
  .bol-box { border: 1px solid #64748b; padding: 10px 12px; min-height: 60px; }
  .bol-box-label { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-bottom: 4px; }
  .bol-box-value { font-size: 13px; color: #0f172a; font-weight: 500; }
  .bol-full-row { grid-column: 1 / -1; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>${t.title}</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
    {{#if ourCompany.address}}<p>{{ourCompany.address}}</p>{{/if}}
  </div>
</div>
<div class="bol-grid">
  <div class="bol-box"><div class="bol-box-label">${t.shipper}</div><div class="bol-box-value">{{ourCompany.name}}<br>{{ourCompany.address}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.consignee}</div><div class="bol-box-value">{{counterparty.legalName}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.vessel}</div><div class="bol-box-value">{{vesselName}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.voyage}</div><div class="bol-box-value">{{voyageNo}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.portLoad}</div><div class="bol-box-value">{{portOfLoading}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.portDischarge}</div><div class="bol-box-value">{{portOfDischarge}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.bl}</div><div class="bol-box-value">{{billOfLadingNo}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.container}</div><div class="bol-box-value">{{containerNo}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.carrier}</div><div class="bol-box-value">{{carrierName}}</div></div>
  <div class="bol-box"><div class="bol-box-label">${t.eta}</div><div class="bol-box-value">{{etaDate}}</div></div>
  <div class="bol-box bol-full-row"><div class="bol-box-label">${t.mode}</div><div class="bol-box-value">{{mode}} · ${t.tracking}: {{trackingRef}}</div></div>
</div>
<h2>${t.desc}</h2>
<table><thead><tr><th style="width:36px">#</th><th>${t.desc}</th><th style="width:80px">${t.qty}</th><th style="width:60px">${t.uom}</th></tr></thead>
<tbody>{{#each lines}}<tr><td>{{add @index 1}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td></tr>{{/each}}</tbody></table>
<div class="doc-footer"><p>{{date}} · {{ourCompany.name}}</p></div>
</body></html>`;
};

export const BOL_TEMPLATE_EN = BOL_BODY('en');
export const BOL_TEMPLATE_RU = BOL_BODY('ru');
export const BOL_TEMPLATE_HE = BOL_BODY('he');

// ── Air Waybill (AWB) ─────────────────────────────────────────────────────
const AWB_BODY = (lang: 'en' | 'ru' | 'he') => {
  const t = {
    en: { title: 'AIR WAYBILL', shipper: 'Shipper', consignee: 'Consignee', carrier: 'Airline', awb: 'AWB No.', departure: 'Airport of Departure', arrival: 'Airport of Destination', desc: 'Description of Goods', qty: 'Qty', uom: 'UoM', weight: 'Gross Weight', tracking: 'Tracking Ref', eta: 'ETA', declaredValue: 'Declared Value', handlingInfo: 'Handling Information' },
    ru: { title: 'АВИАНАКЛАДНАЯ (AIR WAYBILL)', shipper: 'Грузоотправитель', consignee: 'Грузополучатель', carrier: 'Авиакомпания', awb: 'AWB №', departure: 'Аэропорт отправления', arrival: 'Аэропорт назначения', desc: 'Описание груза', qty: 'Кол-во', uom: 'Ед.', weight: 'Вес брутто', tracking: 'Трек-номер', eta: 'ETA', declaredValue: 'Объявленная стоимость', handlingInfo: 'Информация по обработке' },
    he: { title: 'שטר מטען אווירי (AIR WAYBILL)', shipper: 'שולח', consignee: 'נמען', carrier: 'חברת תעופה', awb: 'מס\' AWB', departure: 'שדה תעופה מוצא', arrival: 'שדה תעופה יעד', desc: 'תיאור הסחורה', qty: 'כמות', uom: 'יח\'', weight: 'משקל ברוטו', tracking: 'מעקב', eta: 'תאריך הגעה', declaredValue: 'ערך מוצהר', handlingInfo: 'הוראות טיפול' },
  }[lang];
  const dir = lang === 'he' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="UTF-8"><title>${t.title} {{shipmentNo}}</title>
<style>{{{brandingStyles}}}
  .awb-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0; border: 2px solid #0f172a; margin-bottom: 20px; }
  .awb-box { border: 1px solid #64748b; padding: 10px 12px; min-height: 60px; }
  .awb-box-label { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-bottom: 4px; }
  .awb-box-value { font-size: 13px; color: #0f172a; font-weight: 500; }
  .awb-full-row { grid-column: 1 / -1; }
</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>${t.title}</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
  </div>
</div>
<div class="awb-grid">
  <div class="awb-box"><div class="awb-box-label">${t.shipper}</div><div class="awb-box-value">{{ourCompany.name}}<br>{{ourCompany.address}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.consignee}</div><div class="awb-box-value">{{counterparty.legalName}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.awb}</div><div class="awb-box-value">{{awbNo}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.carrier}</div><div class="awb-box-value">{{airline}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.departure}</div><div class="awb-box-value">{{departureAirport}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.arrival}</div><div class="awb-box-value">{{arrivalAirport}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.eta}</div><div class="awb-box-value">{{etaDate}}</div></div>
  <div class="awb-box"><div class="awb-box-label">${t.tracking}</div><div class="awb-box-value">{{trackingRef}}</div></div>
</div>
<h2>${t.desc}</h2>
<table><thead><tr><th style="width:36px">#</th><th>${t.desc}</th><th style="width:80px">${t.qty}</th><th style="width:60px">${t.uom}</th></tr></thead>
<tbody>{{#each lines}}<tr><td>{{add @index 1}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td></tr>{{/each}}</tbody></table>
<div class="doc-footer"><p>{{date}} · {{ourCompany.name}}</p></div>
</body></html>`;
};
export const AWB_TEMPLATE_EN = AWB_BODY('en');
export const AWB_TEMPLATE_RU = AWB_BODY('ru');
export const AWB_TEMPLATE_HE = AWB_BODY('he');

// ── Certificate of Origin ─────────────────────────────────────────────────
const CO_BODY = (lang: 'en' | 'ru' | 'he') => {
  const t = {
    en: { title: 'CERTIFICATE OF ORIGIN (DRAFT)', exporter: 'Exporter', consignee: 'Consignee', country: 'Country of Origin', transport: 'Means of Transport', remarks: 'Remarks', desc: 'Description of Goods', qty: 'Qty', uom: 'UoM', hsCode: 'HS Code', note: 'This is a draft for submission to the Chamber of Commerce. The official certificate will replace this document after endorsement.' },
    ru: { title: 'СЕРТИФИКАТ ПРОИСХОЖДЕНИЯ (ЧЕРНОВИК)', exporter: 'Экспортёр', consignee: 'Получатель', country: 'Страна происхождения', transport: 'Способ транспортировки', remarks: 'Примечания', desc: 'Описание товара', qty: 'Кол-во', uom: 'Ед.', hsCode: 'Код ТН ВЭД', note: 'Это черновик для подачи в Торгово-промышленную палату. Официальный сертификат заменит этот документ после заверения.' },
    he: { title: 'תעודת מקור (טיוטה)', exporter: 'יצואן', consignee: 'נמען', country: 'ארץ מקור', transport: 'אמצעי תחבורה', remarks: 'הערות', desc: 'תיאור הסחורה', qty: 'כמות', uom: 'יח\'', hsCode: 'קוד מכס', note: 'זוהי טיוטה להגשה ללשכת המסחר. התעודה הרשמית תחליף מסמך זה לאחר אישור.' },
  }[lang];
  const dir = lang === 'he' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="UTF-8"><title>${t.title} {{shipmentNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>${t.title}</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
  </div>
</div>
<div style="display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-bottom:20px;">
  <div><strong>${t.exporter}:</strong><br>{{ourCompany.name}}<br>{{ourCompany.address}}</div>
  <div><strong>${t.consignee}:</strong><br>{{counterparty.legalName}}</div>
  <div><strong>${t.transport}:</strong><br>{{mode}} · {{carrierName}}</div>
  <div><strong>${t.country}:</strong><br>{{#if countryOfOrigin}}{{countryOfOrigin}}{{else}}—{{/if}}</div>
</div>
<h2>${t.desc}</h2>
<table><thead><tr><th style="width:36px">#</th><th>${t.desc}</th><th style="width:80px">${t.qty}</th><th style="width:60px">${t.uom}</th></tr></thead>
<tbody>{{#each lines}}<tr><td>{{add @index 1}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td></tr>{{/each}}</tbody></table>
<div style="margin-top:24px; padding:12px 16px; border:1px dashed #64748b; border-radius:8px; font-size:12px; color:#64748b;">${t.note}</div>
<div class="doc-footer"><p>{{date}} · {{ourCompany.name}}</p></div>
</body></html>`;
};
export const CO_TEMPLATE_EN = CO_BODY('en');
export const CO_TEMPLATE_RU = CO_BODY('ru');
export const CO_TEMPLATE_HE = CO_BODY('he');

// ── Technical Description ─────────────────────────────────────────────────
const TECH_DESC_BODY = (lang: 'en' | 'ru' | 'he') => {
  const t = {
    en: { title: 'TECHNICAL DESCRIPTION', product: 'Product', desc: 'Description', qty: 'Qty', uom: 'UoM', specs: 'Technical Specifications', note: 'This document provides technical details for customs clearance and/or buyer requirements.' },
    ru: { title: 'ТЕХНИЧЕСКОЕ ОПИСАНИЕ ТОВАРА', product: 'Продукт', desc: 'Описание', qty: 'Кол-во', uom: 'Ед.', specs: 'Технические характеристики', note: 'Данный документ предоставляет техническую информацию для таможенного оформления и/или требований покупателя.' },
    he: { title: 'תיאור טכני', product: 'מוצר', desc: 'תיאור', qty: 'כמות', uom: 'יח\'', specs: 'מפרט טכני', note: 'מסמך זה מספק פרטים טכניים לשחרור ממכס ו/או דרישות הקונה.' },
  }[lang];
  const dir = lang === 'he' ? 'rtl' : 'ltr';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head><meta charset="UTF-8"><title>${t.title} {{shipmentNo}}</title>
<style>{{{brandingStyles}}}</style></head>
<body>
<div class="doc-header">
  <div class="doc-header-left">
    <h1>${t.title}</h1>
    <p class="doc-no">{{shipmentNo}} · {{date}}</p>
  </div>
  <div class="doc-header-right">
    {{#if ourCompany.logoUrl}}<img src="{{ourCompany.logoUrl}}" alt="Logo" style="max-height:48px; max-width:180px; object-fit:contain; display:block; margin-bottom:6px; margin-left:auto;">{{/if}}
    <p class="company-name">{{ourCompany.name}}</p>
  </div>
</div>
<h2>${t.product}</h2>
<table><thead><tr><th style="width:36px">#</th><th>${t.desc}</th><th style="width:80px">${t.qty}</th><th style="width:60px">${t.uom}</th></tr></thead>
<tbody>{{#each lines}}<tr><td>{{add @index 1}}</td><td>{{description}}</td><td>{{quantity}}</td><td>{{uom}}</td></tr>{{/each}}</tbody></table>
<div style="margin-top:16px; font-size:11px; color:#64748b;">${t.note}</div>
<div class="doc-footer"><p>{{date}} · {{ourCompany.name}}</p></div>
</body></html>`;
};
export const TECH_DESC_TEMPLATE_EN = TECH_DESC_BODY('en');
export const TECH_DESC_TEMPLATE_RU = TECH_DESC_BODY('ru');
export const TECH_DESC_TEMPLATE_HE = TECH_DESC_BODY('he');

export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  { documentType: 'quotation',         language: 'ru', name: 'КП (рус.)',                          htmlContent: QUOTATION_TEMPLATE_RU },
  { documentType: 'quotation',         language: 'en', name: 'Quotation (EN)',                     htmlContent: QUOTATION_TEMPLATE_EN },
  { documentType: 'quotation',         language: 'he', name: 'הצעת מחיר (עב)',                     htmlContent: QUOTATION_TEMPLATE_HE },
  { documentType: 'specification',     language: 'ru', name: 'Спецификация (рус.)',                htmlContent: SPECIFICATION_TEMPLATE_RU },
  { documentType: 'specification',     language: 'en', name: 'Specification (EN)',                 htmlContent: SPECIFICATION_TEMPLATE_EN },
  { documentType: 'specification',     language: 'he', name: 'מפרט (עב)',                          htmlContent: SPECIFICATION_TEMPLATE_HE },
  { documentType: 'invoice',           language: 'ru', name: 'Счёт на оплату (рус.)',              htmlContent: INVOICE_TEMPLATE_RU },
  { documentType: 'sales_order',       language: 'ru', name: 'Подтверждение заказа (рус.)',        htmlContent: SALES_ORDER_TEMPLATE_RU },
  { documentType: 'sales_order',       language: 'en', name: 'Sales Order Confirmation (EN)',      htmlContent: SALES_ORDER_TEMPLATE_EN },
  { documentType: 'sales_order',       language: 'he', name: 'אישור הזמנה (עב)',                   htmlContent: SALES_ORDER_TEMPLATE_HE },
  { documentType: 'shipment',          language: 'ru', name: 'Уведомление об отгрузке (рус.)',     htmlContent: SHIPMENT_TEMPLATE_RU },
  { documentType: 'shipment',          language: 'en', name: 'Shipment Notice (EN)',               htmlContent: SHIPMENT_TEMPLATE_EN },
  { documentType: 'shipment',          language: 'he', name: 'הודעת משלוח (עב)',                   htmlContent: SHIPMENT_TEMPLATE_HE },
  { documentType: 'cmr',              language: 'en', name: 'CMR (EN)',                            htmlContent: CMR_TEMPLATE_EN },
  { documentType: 'cmr',              language: 'ru', name: 'CMR (рус.)',                          htmlContent: CMR_TEMPLATE_RU },
  { documentType: 'cmr',              language: 'he', name: 'CMR (עב)',                            htmlContent: CMR_TEMPLATE_HE },
  { documentType: 'packing_list',     language: 'en', name: 'Packing List (EN)',                   htmlContent: PACKING_LIST_TEMPLATE_EN },
  { documentType: 'packing_list',     language: 'ru', name: 'Упаковочный лист (рус.)',             htmlContent: PACKING_LIST_TEMPLATE_RU },
  { documentType: 'packing_list',     language: 'he', name: 'רשימת אריזה (עב)',                    htmlContent: PACKING_LIST_TEMPLATE_HE },
  { documentType: 'consignment_note', language: 'ru', name: 'Товарная накладная ТОРГ-12 (рус.)',  htmlContent: CONSIGNMENT_NOTE_TEMPLATE_RU },
  { documentType: 'consignment_note', language: 'en', name: 'Consignment Note (EN)',              htmlContent: CONSIGNMENT_NOTE_TEMPLATE_EN },
  { documentType: 'consignment_note', language: 'he', name: 'שטר מטען (עב)',                      htmlContent: CONSIGNMENT_NOTE_TEMPLATE_HE },
  { documentType: 'bill_of_lading',   language: 'en', name: 'Bill of Lading (EN)',               htmlContent: BOL_TEMPLATE_EN },
  { documentType: 'bill_of_lading',   language: 'ru', name: 'Коносамент (рус.)',                 htmlContent: BOL_TEMPLATE_RU },
  { documentType: 'bill_of_lading',   language: 'he', name: 'שטר מטען ימי (עב)',                 htmlContent: BOL_TEMPLATE_HE },
  { documentType: 'air_waybill',      language: 'en', name: 'Air Waybill (EN)',                  htmlContent: AWB_TEMPLATE_EN },
  { documentType: 'air_waybill',      language: 'ru', name: 'Авианакладная (рус.)',              htmlContent: AWB_TEMPLATE_RU },
  { documentType: 'air_waybill',      language: 'he', name: 'שטר מטען אווירי (עב)',             htmlContent: AWB_TEMPLATE_HE },
  { documentType: 'certificate_of_origin', language: 'en', name: 'Certificate of Origin (EN)',   htmlContent: CO_TEMPLATE_EN },
  { documentType: 'certificate_of_origin', language: 'ru', name: 'Сертификат происхождения (рус.)', htmlContent: CO_TEMPLATE_RU },
  { documentType: 'certificate_of_origin', language: 'he', name: 'תעודת מקור (עב)',              htmlContent: CO_TEMPLATE_HE },
  { documentType: 'technical_description', language: 'en', name: 'Technical Description (EN)',    htmlContent: TECH_DESC_TEMPLATE_EN },
  { documentType: 'technical_description', language: 'ru', name: 'Техническое описание (рус.)',   htmlContent: TECH_DESC_TEMPLATE_RU },
  { documentType: 'technical_description', language: 'he', name: 'תיאור טכני (עב)',              htmlContent: TECH_DESC_TEMPLATE_HE },
];
