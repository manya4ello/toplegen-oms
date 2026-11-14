import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SecurityComplianceController } from './security-compliance.controller';
import { SecurityComplianceService } from './security-compliance.service';

@Module({
  imports: [AuthModule],
  controllers: [SecurityComplianceController],
  providers: [SecurityComplianceService],
  exports: [SecurityComplianceService],
})
export class SecurityComplianceModule {}
