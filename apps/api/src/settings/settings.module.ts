import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import { CommonModule } from '../common/common.module';
import { DatabaseModule } from '../database/database.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { SystemSettingsService } from './system-settings.service';
import { EmailExtractionSettingsService } from './email-extraction-settings.service';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [AiModule, AuthModule, CommonModule, DatabaseModule, UsersModule],
  controllers: [SettingsController],
  providers: [SettingsService, SystemSettingsService, EmailExtractionSettingsService, PermissionsGuard],
  exports: [SettingsService, SystemSettingsService, EmailExtractionSettingsService],
})
export class SettingsModule {}
