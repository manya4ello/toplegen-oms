import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { StorageQuotaService } from './storage-quota.service';

@Controller('storage')
@UseGuards(AuthGuard, PermissionsGuard)
export class StorageQuotaController {
  constructor(private readonly storageQuotaService: StorageQuotaService) {}

  @Get('usage')
  @RequirePermissions('dashboard.read')
  async getUsage() {
    return this.storageQuotaService.getUsage();
  }
}
