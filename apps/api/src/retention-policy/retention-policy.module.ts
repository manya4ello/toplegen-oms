import { RetentionSweepService } from './retention-sweep.service';
import { PiiErasureModule } from '../pii-erasure/pii-erasure.module';
import { RetentionReviewCandidatesService } from './retention-review-candidates.service';
import { BalancesModule } from '../balances/balances.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { ClaimsModule } from '../claims/claims.module';
import { TrialsModule } from '../trials/trials.module';
import { RetentionPrivatePayloadsService } from './retention-private-payloads.service';
import { RetentionStorageSecurityService } from './retention-storage-security.service';
import { UsersModule } from '../users/users.module';
import { RetentionCredentialsService } from './retention-credentials.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RetentionPolicyController } from './retention-policy.controller';
import { RetentionPolicyService } from './retention-policy.service';

@Module({
  imports: [PiiErasureModule, AuthModule, UsersModule, BalancesModule, SalesOrdersModule, RfqsModule, ClaimsModule, TrialsModule],
  controllers: [RetentionPolicyController],
  providers: [RetentionSweepService, RetentionPolicyService, RetentionCredentialsService, RetentionPrivatePayloadsService, RetentionStorageSecurityService, RetentionReviewCandidatesService],
  exports: [RetentionPolicyService, RetentionCredentialsService, RetentionPrivatePayloadsService, RetentionStorageSecurityService, RetentionReviewCandidatesService],
})
export class RetentionPolicyModule {}
