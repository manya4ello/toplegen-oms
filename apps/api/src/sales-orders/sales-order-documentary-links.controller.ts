import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  PayloadTooLargeException,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import type { StorageEngine } from 'multer';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import {
  ATTACHMENTS_ANY_POLICY,
  assertFileTypeAllowed,
  UTF8_FILE_NAMES,
} from '../common/upload-safety';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import {
  quotationNumbers,
  SalesOrderDocumentaryLinksService,
} from './sales-order-documentary-links.service';

const PDF_ADMISSION_BYTES = 25 * 1024 * 1024;
const PDF_REVIEW_BUDGET_MS = 18_000;
const MAX_PDF_ORIGINALS = 10;
const MAX_QUOTATION_REFERENCES = 10;
const receivedBytes = new WeakMap<Request, number>();

const pdfBatchStorage: StorageEngine = {
  _handleFile(request, file, callback) {
    const chunks: Buffer[] = [];
    let size = 0;
    let overBudget = false;
    file.stream.on('data', (chunk: Buffer) => {
      const total = (receivedBytes.get(request) ?? 0) + chunk.length;
      receivedBytes.set(request, total);
      if (total > PDF_ADMISSION_BYTES) {
        overBudget = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    file.stream.once('end', () => {
      if (overBudget) {
        callback(
          new PayloadTooLargeException(
            'PDF originals must total at most 25 MiB',
          ),
        );
        return;
      }
      callback(null, { buffer: Buffer.concat(chunks, size), size });
    });
  },
  _removeFile(_request, file, callback) {
    delete (file as Partial<Express.Multer.File>).buffer;
    callback(null);
  },
};

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class SalesOrderDocumentaryLinksController {
  constructor(
    private readonly links: SalesOrderDocumentaryLinksService,
    private readonly extraction: SupplierDocumentExtractionService,
  ) {}

  @Get('sales-orders/:id/documentary-link')
  @RequirePermissions('sales_order.read', 'rfq.read')
  getOrder(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.links.getOrder(id, actor);
  }

  @Get('sales-orders/:id/documentary-link/candidates')
  @RequirePermissions('sales_order.read', 'rfq.read')
  candidates(
    @Param('id') id: string,
    @Query('q') query: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.links.candidatesForOrder(id, query, actor);
  }

  @Patch('sales-orders/:id/documentary-link')
  @RequirePermissions(
    'sales_order.read',
    'sales_order.manage',
    'rfq.read',
    'rfq.write',
  )
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.links.update(id, body, key, actor);
  }

  @Get('rfqs/:id/documentary-sales-orders')
  @RequirePermissions('rfq.read', 'sales_order.read')
  getRfqOrders(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.links.getRelatedOrders('rfq', id, actor);
  }

  @Get('quotations/:id/documentary-sales-orders')
  @RequirePermissions('quotation.read', 'rfq.read', 'sales_order.read')
  getQuotationOrders(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.links.getRelatedOrders('quotation', id, actor);
  }

  @Post('sales-orders/customer-po-import/quotation-references')
  @RequirePermissions('sales_order.read', 'rfq.read', 'quotation.read')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'files', maxCount: MAX_PDF_ORIGINALS },
        { name: 'file', maxCount: 1 },
      ],
      {
        ...UTF8_FILE_NAMES,
        storage: pdfBatchStorage,
        limits: {
          fields: 0,
          files: MAX_PDF_ORIGINALS,
          fileSize: PDF_ADMISSION_BYTES,
        },
      },
    ),
  )
  async quotationReferences(
    @UploadedFiles()
    upload?: {
      files?: Express.Multer.File[];
      file?: Express.Multer.File[];
    },
  ) {
    const originals = [...(upload?.files ?? []), ...(upload?.file ?? [])];
    if (
      !originals.length ||
      originals.length > MAX_PDF_ORIGINALS ||
      originals.reduce((sum, file) => sum + file.buffer.length, 0) >
        PDF_ADMISSION_BYTES
    ) {
      throw new BadRequestException(
        'Select up to ten PDF originals totaling at most 25 MiB',
      );
    }
    for (const file of originals) {
      if (!file.originalname.toLowerCase().endsWith('.pdf'))
        throw new BadRequestException('Select PDF originals');
      assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
      await assertUploadBytesSafe(file, PDF_ADMISSION_BYTES);
    }

    const signal = AbortSignal.timeout(PDF_REVIEW_BUDGET_MS);
    const deadline = performance.now() + PDF_REVIEW_BUDGET_MS;
    const references = new Set<string>();
    let searched = 0;
    for (const file of originals) {
      const remainingBudgetMs = Math.floor(deadline - performance.now());
      if (remainingBudgetMs <= 0 || signal.aborted) break;
      const options = { remainingBudgetMs, signal };
      const admitted = await this.extraction
        .validateEvidence(
          file.originalname,
          'application/pdf',
          file.buffer,
          options,
        )
        .catch((error) => {
          if (error instanceof BadRequestException) return null;
          throw error;
        });
      if (!admitted || signal.aborted) continue;
      const result = await this.extraction.extractNative(
        admitted,
        file.buffer,
        {
          remainingBudgetMs: Math.max(
            1,
            Math.floor(deadline - performance.now()),
          ),
          signal,
        },
      );
      if (result.status !== 'succeeded' || signal.aborted) continue;
      searched++;
      for (const number of quotationNumbers(result.text))
        references.add(number);
      if (references.size > MAX_QUOTATION_REFERENCES) break;
    }
    return {
      references: [...references].slice(0, MAX_QUOTATION_REFERENCES),
      status:
        searched === 0
          ? 'manual'
          : searched < originals.length ||
              references.size > MAX_QUOTATION_REFERENCES
            ? 'partial'
            : 'read',
    };
  }
}
