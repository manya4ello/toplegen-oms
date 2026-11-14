import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { InternalAuthModule } from '../internal-auth/internal-auth.module';
import { SupportService } from './support.service';
import { SupportTenantController, SupportInternalController } from './support.controller';

@Module({
  imports: [AuthModule, DatabaseModule, InternalAuthModule],
  controllers: [SupportTenantController, SupportInternalController],
  providers: [SupportService],
  exports: [SupportService],
})
export class SupportModule {}
