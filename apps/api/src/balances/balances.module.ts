import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { CurrenciesModule } from '../currencies/currencies.module';
import { DocumentsModule } from '../documents/documents.module';
import { UsersModule } from '../users/users.module';
import { AlertsModule } from '../alerts/alerts.module';
import { BalancesController } from './balances.controller';
import { BalanceAdjustmentService } from './balance-adjustment.service';
import { BalancesService } from './balances.service';
import { FinanceLedgerService } from './finance-ledger.service';
import { FinanceSnapshotService } from './finance-snapshot.service';

@Module({
  imports: [AuthModule, CompaniesModule, CurrenciesModule, DocumentsModule, UsersModule, forwardRef(() => AlertsModule)],
  controllers: [BalancesController],
  providers: [BalanceAdjustmentService, BalancesService, FinanceLedgerService, FinanceSnapshotService],
  exports: [BalanceAdjustmentService, BalancesService, FinanceLedgerService, FinanceSnapshotService],
})
export class BalancesModule {}
