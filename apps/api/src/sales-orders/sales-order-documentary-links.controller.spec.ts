import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { SalesOrderDocumentaryLinksController } from './sales-order-documentary-links.controller';
import { SalesOrderDocumentaryLinksService } from './sales-order-documentary-links.service';

function syntheticPurchaseOrder(
  text = 'Synthetic purchase order for QT-2099-3104 and QT-2099-9999-VOID',
  name = 'synthetic-po.pdf',
): Express.Multer.File {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let content = '%PDF-1.4\n';
  const offsets: string[] = [];
  for (const [index, value] of objects.entries()) {
    offsets.push(String(Buffer.byteLength(content)).padStart(10, '0'));
    content += `${index + 1} 0 obj\n${value}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(content);
  content += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${offset} 00000 n \n`).join('')}`;
  content += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const buffer = Buffer.from(content);
  return {
    buffer,
    originalname: name,
    mimetype: 'application/pdf',
    size: buffer.length,
  } as Express.Multer.File;
}

it('reads only complete quotation number tokens from a synthetic PDF using the native parser child', async () => {
  const extractor = new SupplierDocumentExtractionService(undefined, {
    async create() {
      return {
        async attach() {},
        async didExceedMemory() {
          return false;
        },
        async cleanup() {},
      };
    },
  });
  const controller = new SalesOrderDocumentaryLinksController(
    {} as never,
    extractor,
  );
  await expect(
    controller.quotationReferences({ file: [syntheticPurchaseOrder()] }),
  ).resolves.toEqual({
    references: ['QT-2099-3104'],
    status: 'read',
  });
});

it('keeps the manual path when no production parser sandbox is available', async () => {
  const extractor = new SupplierDocumentExtractionService(undefined, {
    async create() {
      return null;
    },
  });
  const controller = new SalesOrderDocumentaryLinksController(
    {} as never,
    extractor,
  );
  await expect(
    controller.quotationReferences({ file: [syntheticPurchaseOrder()] }),
  ).resolves.toEqual({
    references: [],
    status: 'manual',
  });
  await expect(
    controller.quotationReferences({
      files: [{ ...syntheticPurchaseOrder(), buffer: Buffer.from('fake') }],
    }),
  ).rejects.toMatchObject({ status: 400 });
});

it('reads through a cover first, deduplicates multiple exact references, and reports an unreadable original', async () => {
  const extractor = new SupplierDocumentExtractionService(undefined, {
    async create() {
      return {
        async attach() {},
        async didExceedMemory() {
          return false;
        },
        async cleanup() {},
      };
    },
  });
  const controller = new SalesOrderDocumentaryLinksController(
    {} as never,
    extractor,
  );
  const cover = syntheticPurchaseOrder(
    'Cover sheet for purchasing originals only',
    'cover.pdf',
  );
  const order = syntheticPurchaseOrder(
    'Customer PO cites QT-2099-3104 and QT-2099-3105',
    'order.pdf',
  );
  const supporting = syntheticPurchaseOrder(
    'Supporting notes repeat quotation QT-2099-3104',
    'details.pdf',
  );
  await expect(
    controller.quotationReferences({ files: [cover, order, supporting] }),
  ).resolves.toEqual({
    references: ['QT-2099-3104', 'QT-2099-3105'],
    status: 'read',
  });
  await expect(
    controller.quotationReferences({
      files: [syntheticPurchaseOrder('', 'image-only.pdf'), order],
    }),
  ).resolves.toEqual({
    references: ['QT-2099-3104', 'QT-2099-3105'],
    status: 'partial',
  });
}, 25_000);

it('admits a multipart PDF batch only within the aggregate upload budget', async () => {
  const validateEvidence = jest.fn().mockResolvedValue(null);
  const module = await Test.createTestingModule({
    controllers: [SalesOrderDocumentaryLinksController],
    providers: [
      { provide: SalesOrderDocumentaryLinksService, useValue: {} },
      {
        provide: SupplierDocumentExtractionService,
        useValue: { validateEvidence },
      },
    ],
  })
    .overrideGuard(AuthGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(PermissionsGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const app = await module.createNestApplication().init();
  const path = '/sales-orders/customer-po-import/quotation-references';
  const small = syntheticPurchaseOrder().buffer;
  const large = Buffer.concat([small, Buffer.alloc(13 * 1024 * 1024)]);
  try {
    await request(app.getHttpServer())
      .post(path)
      .attach('files', large, {
        filename: 'cover.pdf',
        contentType: 'application/pdf',
      })
      .attach('files', large, {
        filename: 'purchase-order.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);
    expect(validateEvidence).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .post(path)
      .attach('files', small, {
        filename: 'cover.pdf',
        contentType: 'application/pdf',
      })
      .attach('files', small, {
        filename: 'purchase-order.pdf',
        contentType: 'application/pdf',
      })
      .expect(201, { references: [], status: 'manual' });
    expect(validateEvidence).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});
