import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BalancesService } from './balances/balances.service';
import { InventoryService } from './inventory/inventory.service';
import { LogisticsService } from './logistics/logistics.service';

@Injectable()
export class SeedIntegrityService implements OnModuleInit {
  private readonly logger = new Logger(SeedIntegrityService.name);

  constructor(
    private readonly logisticsService: LogisticsService,
    private readonly inventoryService: InventoryService,
    private readonly balancesService: BalancesService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.DATABASE_BASELINE_SEED === 'false') {
      this.logger.log('Seed integrity checks skipped (DATABASE_BASELINE_SEED=false)');
      return;
    }

    // logistics.validateSeedLinks is async (per-tenant bucket, BUG-135 Phase B).
    await this.logisticsService.validateSeedLinks();
    await this.inventoryService.validateSeedLinks();
    await this.balancesService.validateSeedLinks();

    this.logger.log('Seed integrity checks passed');
  }
}
