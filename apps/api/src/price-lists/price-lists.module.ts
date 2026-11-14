import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { ProductsModule } from '../products/products.module';
import { PriceListsController } from './price-lists.controller';
import { PriceListsService } from './price-lists.service';
import { PriceListImportWorker } from './price-list-import.worker';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    ProductsModule,
    MulterModule.register({ limits: { fileSize: 10 * 1024 * 1024 } }),
  ],
  controllers: [PriceListsController],
  providers: [PriceListsService, PriceListImportWorker],
  exports: [PriceListsService],
})
export class PriceListsModule {}
