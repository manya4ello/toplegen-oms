import {
  Controller,
  Get,
  Post,
  UploadedFile,
  Body,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { MigrationService } from './migration.service';
import { admitMigrationFile, admitMigrationMetadata, parseMigrationMappingJson } from './migration-import.admission';

@Controller('migration')
@UseGuards(AuthGuard, PermissionsGuard)
export class MigrationController {
  constructor(private readonly migrationService: MigrationService) {}

  @Get('status')
  @RequirePermissions('settings.manage')
  getStatus() {
    return this.migrationService.getStatus();
  }

  @Post('companies')
  @RequirePermissions('settings.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async importCompanies(
    @UploadedFile() file: Express.Multer.File,
    @Body('mappingJson') mappingJson: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const mapping = parseMigrationMappingJson('companies', mappingJson);
    admitMigrationMetadata(file);
    await admitMigrationFile(file.buffer);
    return this.migrationService.importCompanies(file.buffer, mapping, actor);
  }

  @Post('products')
  @RequirePermissions('settings.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async importProducts(
    @UploadedFile() file: Express.Multer.File,
    @Body('mappingJson') mappingJson: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const mapping = parseMigrationMappingJson('products', mappingJson);
    admitMigrationMetadata(file);
    await admitMigrationFile(file.buffer);
    return this.migrationService.importProducts(file.buffer, mapping, actor);
  }

  @Post('balances')
  @RequirePermissions('settings.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async importBalances(
    @UploadedFile() file: Express.Multer.File,
    @Body('mappingJson') mappingJson: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const mapping = parseMigrationMappingJson('balances', mappingJson);
    admitMigrationMetadata(file);
    await admitMigrationFile(file.buffer);
    return this.migrationService.importBalances(file.buffer, mapping, actor);
  }
}
