import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { ContractsService } from './contracts.service';
import type {
  ChangeContractStatusRequest,
  CreateContractRequest,
  UpdateContractRequest,
  VoidContractRequest,
} from './contracts.types';

@Controller('contracts')
@UseGuards(AuthGuard, PermissionsGuard)
export class ContractsController {
  constructor(
    private readonly contractsService: ContractsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Get()
  @RequirePermissions('companies.read')
  listContracts(
    @Query('companyId') companyId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.contractsService.list(companyId, actor);
  }

  @Get(':id')
  @RequirePermissions('companies.read')
  getContract(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.contractsService.get(id, actor);
  }

  @Post()
  @RequirePermissions('companies.write')
  async createContract(
    @Body() body: CreateContractRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = idempotencyKey?.trim();
    if (!key) return this.contractsService.create(body, actor);

    const result = await this.idempotencyService.run(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key,
        method: 'POST',
        path: '/contracts',
        requestBody: body,
      },
      () => this.contractsService.create(body, actor),
    );
    return result.response;
  }

  @Patch(':id')
  @RequirePermissions('companies.write')
  updateContract(
    @Param('id') id: string,
    @Body() body: UpdateContractRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.contractsService.update(id, body, actor);
  }

  @Patch(':id/status')
  @RequirePermissions('companies.write')
  changeContractStatus(
    @Param('id') id: string,
    @Body() body: ChangeContractStatusRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.contractsService.changeStatus(id, body, actor);
  }

  @Patch(':id/void')
  @RequirePermissions('companies.write')
  voidContract(
    @Param('id') id: string,
    @Body() body: VoidContractRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.contractsService.void(id, body, actor);
  }
}
