import { Module, forwardRef } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { AuthModule } from '../auth/auth.module';
import { StorageQuotaController } from './storage-quota.controller';
import { StorageQuotaService } from './storage-quota.service';

@Module({
  // forwardRef breaks the require cycle AlertsModule → MessengerModule → … →
  // AttachmentsModule → StorageQuotaModule → AlertsModule (BUG-159 added the
  // quota→alerts edge). Without it AlertsModule resolves to `undefined` at
  // @Module-decorator eval time. Provider-level injection is non-circular
  // (AlertsService does not depend on StorageQuotaService), so a module-level
  // forwardRef is sufficient — no @Inject(forwardRef()) on the constructor.
  imports: [forwardRef(() => AlertsModule), AuthModule],
  controllers: [StorageQuotaController],
  providers: [StorageQuotaService],
  exports: [StorageQuotaService],
})
export class StorageQuotaModule {}
