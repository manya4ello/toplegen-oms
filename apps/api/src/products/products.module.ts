import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PermissionsGuard } from '../auth/permissions.guard';
import { UsersModule } from '../users/users.module';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [ProductsController],
  providers: [ProductsService, PermissionsGuard],
  exports: [ProductsService],
})
export class ProductsModule {}
