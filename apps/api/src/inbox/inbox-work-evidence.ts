import { Prisma } from '@prisma/client';
import { effectivePromisedDate, salesOrderPromiseFields } from '../sales-orders/sales-order-promise';
import {
  compareMail,
  evidenceTokens,
  parseLine,
  type WorkLine,
  type WorkMatch,
  type WorkRecord,
} from './inbox-work-match';

function lines(
  value: unknown,
  currency?: string | null,
  due?: string | null,
  priceKey = 'unitPrice',
): WorkLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((l) => {
    if (!l || typeof l !== 'object') return [];
    const sku =
      l.sku ??
      l.internalCode ??
      l.mpn ??
      l.product?.internalCode ??
      l.requestedText ??
      l.productName ??
      l.description;
    if (!sku || l.quantity == null) return [];
    const raw = String(l[priceKey] ?? '').match(
      /^(?:([A-Z]{3})\s+)?(\d+(?:\.\d+)?)$/,
    );
    const date = l.requestedDueDate ?? l.dueDate ?? due;
    return [
      {
        sku: String(sku),
        qty: String(l.quantity),
        unit: l.uom ?? l.uomCode,
        price: raw?.[2],
        currency: raw?.[1] ?? l.currencyCode ?? currency ?? undefined,
        due:
          date instanceof Date
            ? date.toISOString().slice(0, 10)
            : (date ?? undefined),
      },
    ];
  });
}
export async function assessEmail(
  db: Prisma.TransactionClient,
  tenantId: string,
  threadId: string,
): Promise<WorkMatch> {
  const thread = await db.salesIntakeThread.findFirstOrThrow({
    where: { id: threadId, tenantId, sourceType: 'email' },
    select: {
      subject: true,
      companyId: true,
      messages: {
        where: { direction: 'incoming' },
        take: 2,
        select: {
          id: true,
          bodyText: true,
          externalSenderId: true,
          senderText: true,
          parsedJson: true,
          connectorId: true,
          emailAttachmentDescriptorCount: true,
          emailAttachmentDescriptorStatus: true,
          emailAttachments: {
            select: { fileName: true, contentHash: true, status: true },
          },
          extractionJobs: {
            where: { tenantId, status: 'completed' },
            select: {
              items: {
                select: {
                  sku: true,
                  mpn: true,
                  quantity: true,
                  unit: true,
                  unitPrice: true,
                  currencyCode: true,
                },
              },
            },
          },
        },
      },
    },
  });
  const message = thread.messages[0];
  if (!message || thread.messages.length !== 1)
    return { state: 'new', reasons: ['multiple_messages'] };
  const sender =
    message.externalSenderId ??
    message.senderText?.match(/<([^<>]+)>/)?.[1] ??
    message.senderText;
  const contacts = sender
    ? await db.crmContact.findMany({
        where: {
          company: { tenantId, isActive: true },
          isActive: true,
          email: { equals: sender, mode: 'insensitive' },
        },
        select: { companyId: true },
        distinct: ['companyId'],
        take: 2,
      })
    : [];
  if (
    contacts.length !== 1 ||
    (thread.companyId && thread.companyId !== contacts[0]!.companyId)
  )
    return { state: 'new', reasons: ['sender_unknown'] };
  const companyId = contacts[0]!.companyId;
  const attachments = message.emailAttachments;
  const hashes = attachments.flatMap((a) =>
    a.contentHash && a.status === 'stored' ? [a.contentHash] : [],
  );
  const names = attachments.map((a) => a.fileName);
  const extracted = message.extractionJobs.flatMap((j) =>
    j.items.flatMap((l) =>
      l.sku || l.mpn
        ? [
            {
              sku: (l.sku ?? l.mpn)!,
              qty: l.quantity?.toFixed() ?? '',
              unit: l.unit ?? undefined,
              price: l.unitPrice?.toFixed(),
              currency: l.currencyCode ?? undefined,
            },
          ]
        : [],
    ),
  );
  const text = [
    thread.subject,
    message.bodyText,
    ...names,
    ...extracted.map((l) => l.sku),
  ].join('\n');
  if (text.length > 100000) return { state: 'new', reasons: ['too_large'] };
  const tokens = [
    ...new Set([
      ...evidenceTokens(text),
      ...names.flatMap((n) => evidenceTokens(n.replace(/\.[^.]+$/, ''))),
    ]),
  ];
  if (tokens.length > 256) return { state: 'new', reasons: ['too_large'] };
  const ref = { in: tokens, mode: 'insensitive' as const };
  const providerThread = (
    message.parsedJson as { emailSource?: { providerThreadId?: string } } | null
  )?.emailSource?.providerThreadId;
  const siblings =
    providerThread && message.connectorId
      ? await db.salesIntakeMessage.findMany({
          where: {
            thread: { tenantId },
            connectorId: message.connectorId,
            parsedJson: {
              path: ['emailSource', 'providerThreadId'],
              equals: providerThread,
            },
          },
          select: { threadId: true },
          take: 101,
        })
      : [];
  if (siblings.length > 100) return { state: 'new', reasons: ['ambiguous'] };
  const threadIds = [threadId, ...siblings.map((s) => s.threadId)];
  async function candidates(recent: boolean) {
    const match = <T extends object>(where: T) =>
      recent
        ? { createdAt: { gte: new Date(Date.now() - 90 * 86400000) } }
        : where;
    const limit = recent ? 51 : 2;
    const [rfqs, quotes, orders, pos, responses, trades, shipments, claims] =
      await Promise.all([
        db.salesRfq.findMany({
          where: {
            tenantId,
            requesterCompanyId: companyId,
            ...match({
              OR: [{ rfqNo: ref }, { sourceThreadId: { in: threadIds } }],
            }),
          },
          select: {
            id: true,
            rfqNo: true,
            lines: { include: { product: { select: { internalCode: true } } } },
          },
          take: limit,
        }),
        db.salesQuotation.findMany({
          where: {
            tenantId,
            requesterCompanyId: companyId,
            ...match({ quotationNo: ref }),
          },
          select: {
            id: true,
            quotationNo: true,
            currentRevisionNo: true,
            revisionsJson: true,
            currencyCode: true,
          },
          take: limit,
        }),
        db.salesOrder.findMany({
          where: {
            tenantId,
            companyId,
            status: { notIn: ['draft', 'cancelled', 'canceled'] },
            ...match({
              OR: [
                { orderNo: ref },
                { sourceReference: ref },
                { sourceDocumentHash: { in: hashes } },
              ],
            }),
          },
          select: {
            id: true,
            orderNo: true,
            sourceReference: true,
            sourceDocumentHash: true,
            linesJson: true,
            currencyCode: true,
            ...salesOrderPromiseFields,
          },
          take: limit,
        }),
        db.procPurchaseOrder.findMany({
          where: {
            tenantId,
            supplierCompanyId: companyId,
            status: { notIn: ['draft', 'cancelled', 'canceled'] },
            ...match({ OR: [{ poNo: ref }, { externalSourceReference: ref }] }),
          },
          select: {
            id: true,
            poNo: true,
            externalSourceReference: true,
            linesJson: true,
            lines: true,
            currencyCode: true,
            etaDate: true,
          },
          take: limit,
        }),
        db.procSupplierResponse.findMany({
          where: {
            tenantId,
            supplierInquiry: { supplierCompanyId: companyId },
            ...match({
              OR: [
                { sourceThreadId: { in: threadIds } },
                { supplierInquiry: { inquiryNo: ref } },
              ],
            }),
          },
          select: {
            id: true,
            supplierInquiry: { select: { inquiryNo: true } },
            parseResultJson: true,
          },
          take: limit,
        }),
        db.procDirectTradeRecord.findMany({
          where: {
            tenantId,
            status: { notIn: ['cancelled', 'voided'] },
            OR: [
              {
                customerCompanyId: companyId,
                ...match({
                  OR: [
                    { recordNo: ref },
                    { saleReference: ref },
                    { sourceThreadId: { in: threadIds } },
                  ],
                }),
              },
              {
                supplierCompanyId: companyId,
                ...match({
                  OR: [
                    { recordNo: ref },
                    { purchaseReference: ref },
                    { sourceThreadId: { in: threadIds } },
                  ],
                }),
              },
            ],
          },
          select: {
            id: true,
            recordNo: true,
            customerCompanyId: true,
            saleReference: true,
            purchaseReference: true,
            linesJson: true,
            saleCurrencyCode: true,
            purchaseCurrencyCode: true,
            expectedArrivalDate: true,
          },
          take: limit,
        }),
        db.logShipment.findMany({
          where: {
            tenantId,
            AND: [
              {
                OR: [
                  { sourceSalesOrder: { companyId } },
                  { sourcePurchaseOrder: { supplierCompanyId: companyId } },
                ],
              },
              match({
                OR: [
                  { shipmentNo: ref },
                  { trackingRef: ref },
                  { billOfLadingNo: ref },
                ],
              }),
            ],
          },
          select: {
            id: true,
            shipmentNo: true,
            trackingRef: true,
            billOfLadingNo: true,
            lines: true,
            etaDate: true,
          },
          take: limit,
        }),
        db.claim.findMany({
          where: {
            tenantId,
            clientCompanyId: companyId,
            ...match({ claimNo: ref }),
          },
          select: { id: true, claimNo: true, items: true, currencyCode: true },
          take: limit,
        }),
      ]);
    const docs: WorkRecord[] = [];
    function add(
      type: string,
      id: string,
      number: string,
      refs: (string | null)[],
      items: WorkLine[],
      hash?: string | null,
    ) {
      docs.push({
        type,
        id,
        number,
        refs: refs.filter((s): s is string => !!s),
        lines: items,
        hashes: hash ? [hash] : [],
      });
    }
    for (const d of rfqs)
      add('rfq', d.id, d.rfqNo, [], lines(d.lines, null, null, 'targetPrice'));
    for (const d of quotes) {
      const rev = Array.isArray(d.revisionsJson)
        ? d.revisionsJson.find(
            (r) =>
              r &&
              typeof r === 'object' &&
              !Array.isArray(r) &&
              r.revisionNo === d.currentRevisionNo,
          )
        : null;
      add(
        'quotation',
        d.id,
        d.quotationNo,
        [],
        lines(
          rev && typeof rev === 'object' && !Array.isArray(rev)
            ? rev.lines
            : null,
          d.currencyCode,
        ),
      );
    }
    for (const d of orders)
      add(
        'sales_order',
        d.id,
        d.orderNo,
        [d.sourceReference],
        lines(d.linesJson, d.currencyCode, effectivePromisedDate(d)),
        d.sourceDocumentHash,
      );
    for (const d of pos)
      add(
        'purchase_order',
        d.id,
        d.poNo,
        [d.externalSourceReference],
        lines(
          d.lines.length ? d.lines : d.linesJson,
          d.currencyCode,
          d.etaDate,
          'unitCost',
        ),
      );
    for (const d of responses)
      add(
        'supplier_response',
        d.id,
        d.supplierInquiry.inquiryNo,
        [],
        lines((d.parseResultJson as { lines?: unknown } | null)?.lines),
      );
    for (const d of trades) {
      const sale = d.customerCompanyId === companyId;
      add(
        'direct_trade_record',
        d.id,
        d.recordNo,
        [sale ? d.saleReference : d.purchaseReference],
        lines(
          d.linesJson,
          sale ? d.saleCurrencyCode : d.purchaseCurrencyCode,
          d.expectedArrivalDate?.toISOString().slice(0, 10),
          sale ? 'saleUnitPrice' : 'purchaseUnitPrice',
        ),
      );
    }
    for (const d of shipments)
      add(
        'shipment',
        d.id,
        d.shipmentNo,
        [d.trackingRef, d.billOfLadingNo],
        lines(d.lines, null, d.etaDate),
      );
    for (const d of claims)
      add('claim', d.id, d.claimNo, [], lines(d.items, d.currencyCode));
    return {
      docs,
      truncated:
        recent &&
        [rfqs, quotes, orders, pos, responses, trades, shipments, claims].some(
          (rows) => rows.length === limit,
        ),
    };
  }
  let { docs } = await candidates(false);
  // A fresh subject can contain only product lines. Search this company's recent
  // documents, refuse a truncated search, and require an unambiguous match.
  const mentioned = new Set(
    [
      ...message.bodyText
        .split(/\r?\n/)
        .flatMap((s) => parseLine(s)?.sku ?? []),
      ...extracted.map((l) => l.sku),
    ].map((s) => s.toUpperCase()),
  );
  if (!docs.length && mentioned.size) {
    const recent = await candidates(true);
    if (recent.truncated) return { state: 'new', reasons: ['ambiguous'] };
    docs = recent.docs.filter((d) =>
      d.lines.some((l) => mentioned.has(l.sku.toUpperCase())),
    );
    // SKU overlap alone is a suggestion. Repeat orders for identical goods are common.
    if (docs.length === 1)
      return {
        state: 'differences',
        target: {
          type: docs[0]!.type,
          id: docs[0]!.id,
          number: docs[0]!.number,
        },
        reasons: ['insufficient_detail'],
      };
  }
  return compareMail(
    {
      subject: thread.subject ?? '',
      body: message.bodyText,
      attachmentNames: names,
      hashes,
      unreadAttachments:
        attachments.length !== hashes.length ||
        (message.emailAttachmentDescriptorCount ?? 0) > attachments.length ||
        /failed|pending|incomplete|rejected/.test(
          message.emailAttachmentDescriptorStatus ?? '',
        ),
      extracted,
    },
    docs,
  );
}
