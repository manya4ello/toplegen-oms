import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PiiErasureModule } from '../pii-erasure/pii-erasure.module';
import { PrivacyComplianceController } from './privacy-compliance.controller';
import { PrivacyComplianceService } from './privacy-compliance.service';

@Module({
  imports: [AuthModule, PiiErasureModule],
  controllers: [PrivacyComplianceController],
  providers: [PrivacyComplianceService],
  exports: [PrivacyComplianceService],
})
export class PrivacyComplianceModule {}
