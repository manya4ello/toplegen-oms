import {
  Body,
  Controller,
  Headers,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { UTF8_FILE_NAMES } from '../common/upload-safety';
import {
  CustomerPoBuyerService,
  type CustomerPoBuyerCommand,
} from './customer-po-buyer.service';

@Controller(['sales-orders', 'api/v1/sales-orders'])
@UseGuards(AuthGuard, PermissionsGuard)
export class CustomerPoBuyerController {
  constructor(private readonly buyers: CustomerPoBuyerService) {}

  @Post(':orderId/customer-evidence')
  @RequirePermissions('sales_order.manage', 'sales_order.read')
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  evidence(
    @Param('orderId') id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.buyers.uploadEvidence(id, file, actor, key);
  }

  @Post(':orderId/customer-resolution')
  @RequirePermissions(
    'sales_order.manage',
    'sales_order.read',
    'companies.read',
  )
  resolve(
    @Param('orderId') id: string,
    @Body() body: CustomerPoBuyerCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.buyers.resolve(id, body, actor, key);
  }
}
