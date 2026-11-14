import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StorageQuotaModule } from '../storage-quota/storage-quota.module';
import { WikiController } from './wiki.controller';
import { WikiService } from './wiki.service';

@Module({
  imports: [AuthModule, StorageQuotaModule],
  controllers: [WikiController],
  providers: [WikiService],
  exports: [WikiService],
})
export class WikiModule {}
