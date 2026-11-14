import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PriceListsService } from './price-lists.service';

const WORKER_POLL_MS = 2_000;

@Injectable()
export class PriceListImportWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(PriceListImportWorker.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(private readonly priceListsService: PriceListsService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), WORKER_POLL_MS);
    this.timer.unref?.();
    void this.tick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.priceListsService.processNextImportJob();
    } catch (error) {
      this.logger.error(
        `Price-list worker tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }
}
