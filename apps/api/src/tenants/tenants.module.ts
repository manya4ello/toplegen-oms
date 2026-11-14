import { forwardRef, Module } from '@nestjs/common';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';
import { AuthModule } from '../auth/auth.module';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DatabaseModule } from '../database/database.module';
import { SingleCompanyBootstrapService } from './single-company-bootstrap.service';

@Module({
  imports: [DatabaseModule, forwardRef(() => AuthModule)],
  controllers: [TenantsController],
  providers: [
    TenantsService,
    SingleCompanyBootstrapService,
    AuthGuard,
    PermissionsGuard,
  ],
  exports: [TenantsService, SingleCompanyBootstrapService],
})
export class TenantsModule {}
