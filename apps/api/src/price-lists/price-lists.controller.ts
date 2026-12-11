import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { UTF8_FILE_NAMES } from '../common/upload-safety';

import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard';
import { canReadSupplierTiers, SupplierTierVisibilityInterceptor } from '../auth/supplier-tier-visibility';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PriceListsService } from './price-lists.service';
import type {
  CreateAndMatchUnmatchedItemBody,
  ImportPriceListBody,
  MatchUnmatchedItemBody,
} from './price-lists.types';
import { parsePaginationParams } from '../common/pagination';
import {
  cleanupPriceListImportArtifact,
  priceListImportDiskStorage,
} from './price-list-import.storage';
import {
  admitPriceListMetadata,
  parsePriceListMappingJson,
} from './price-list-import.admission';

@Controller('price-lists')
@UseInterceptors(SupplierTierVisibilityInterceptor)
@UseGuards(AuthGuard, PermissionsGuard)
export class PriceListsController {
  constructor(private readonly priceListsService: PriceListsService) {}

  @Get('line-prices')
  @RequirePermissions('products.read')
  getLinePrices(
    @Query('supplierCompanyId') supplierCompanyId: string | undefined,
    @Query('productIds') productIds: string | string[] | undefined,
    @CurrentUser() actor?: AuthUser,
  ) {
    const ids =
      productIds == null
        ? []
        : Array.isArray(productIds)
          ? productIds
          : [productIds];
    return this.priceListsService.getLinePrices(supplierCompanyId, ids, canReadSupplierTiers(actor));
  }

  @Get('history/:supplierCompanyId')
  @RequirePermissions('products.read')
  getImportHistory(@Param('supplierCompanyId') supplierCompanyId: string) {
    return this.priceListsService.getImportHistory(supplierCompanyId);
  }

  @Get('profile/:supplierCompanyId')
  @RequirePermissions('products.read')
  getSupplierProfile(@Param('supplierCompanyId') supplierCompanyId: string) {
    return this.priceListsService.getSupplierProfile(supplierCompanyId);
  }

  @Get('unmatched/:importId')
  @RequirePermissions('products.read')
  getUnmatchedItems(
    @Param('importId') importId: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('q') query?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.priceListsService.getUnmatchedItems(
      importId,
      offset,
      limit,
      query,
    );
  }

  @Get('imports/:importId')
  @RequirePermissions('products.read')
  getImportStatus(@Param('importId') importId: string) {
    return this.priceListsService.getImportStatus(importId);
  }

  @Post('import')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('price_list.import')
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      storage: priceListImportDiskStorage,
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async importPriceList(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: ImportPriceListBody,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    try {
      admitPriceListMetadata(file);
      if (
        typeof body?.supplierCompanyId !== 'string' ||
        !body.supplierCompanyId.trim() ||
        !body.mappingJson
      ) {
        throw new BadRequestException(
          'supplierCompanyId and mappingJson are required',
        );
      }

      const mapping = parsePriceListMappingJson(body.mappingJson);

      return await this.priceListsService.enqueuePriceListImport(
        body.supplierCompanyId,
        body.supplierName,
        {
          path: file.path,
          originalname: file.originalname,
          size: file.size,
        },
        mapping,
        actor,
      );
    } catch (error) {
      await cleanupPriceListImportArtifact(file);
      throw error;
    }
  }

  @Post('match')
  @RequirePermissions('price_list.import')
  matchUnmatchedItem(
    @Body() body: MatchUnmatchedItemBody,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.priceListsService.matchUnmatchedItem(body, actor);
  }

  @Patch(':importId/status')
  @RequirePermissions('price_list.import')
  async updateImportStatus(
    @Param('importId') importId: string,
    @Body() body: { status: 'active' | 'stale' | 'archived' },
    @CurrentUser() actor: AuthUser,
  ) {
    if (!['active', 'stale', 'archived'].includes(body.status)) {
      throw new BadRequestException(
        'status must be active, stale, or archived',
      );
    }
    await this.priceListsService.updateImportStatus(
      importId,
      body.status,
      actor,
    );
    return { importId, status: body.status };
  }

  @Post('create-and-match')
  @RequirePermissions('price_list.import')
  async createAndMatch(
    @Body() body: CreateAndMatchUnmatchedItemBody,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!body.productName?.trim()) {
      throw new BadRequestException('productName is required');
    }
    if (!body.sku?.trim()) {
      throw new BadRequestException('sku is required');
    }

    return this.priceListsService.createAndMatchUnmatchedItem(body, actor);
  }
}
