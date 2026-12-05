import {
  BadRequestException,
  Body,
  Controller,
  Get,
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
import { TasksService } from './tasks.service';
import type {
  ActivateControlledTaskRequest,
  CreateTaskRequest,
  UpdateTaskRequest,
} from './tasks.types';

@Controller('tasks')
@UseGuards(AuthGuard, PermissionsGuard)
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  /** My tasks, segmented for the My Tasks view. ?filter=all includes completed */
  @Get('my')
  @RequirePermissions('tasks.read')
  getMyTasks(@CurrentUser() actor: AuthUser, @Query('filter') filter?: string) {
    return this.tasksService.getMyTasks(actor.id, filter === 'all');
  }

  @Get('assignees')
  @RequirePermissions('tasks.read')
  listAssignees() {
    return this.tasksService.listAssignees();
  }

  /** Tasks attached to a specific entity — at least one entity filter is required */
  @Get()
  @RequirePermissions('tasks.read')
  getByEntity(
    @CurrentUser() actor: AuthUser,
    @Query('rfqId') rfqId?: string,
    @Query('quotationId') quotationId?: string,
    @Query('salesOrderId') salesOrderId?: string,
    @Query('purchaseOrderId') purchaseOrderId?: string,
    @Query('shipmentId') shipmentId?: string,
    @Query('companyId') companyId?: string,
    @Query('claimId') claimId?: string,
    @Query('inventoryMovementId') inventoryMovementId?: string,
    @Query('supportTicketId') supportTicketId?: string,
  ) {
    const filters = {
      rfqId,
      quotationId,
      salesOrderId,
      purchaseOrderId,
      shipmentId,
      companyId,
      claimId,
      inventoryMovementId,
      supportTicketId,
    };
    if (!Object.values(filters).some(Boolean)) {
      throw new BadRequestException(
        'At least one entity filter (rfqId, salesOrderId, etc.) is required',
      );
    }
    return this.tasksService.getTasksByEntity(filters, actor);
  }

  @Get(':id')
  @RequirePermissions('tasks.read')
  getTask(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.tasksService.getTask(id, actor);
  }

  @Post()
  @RequirePermissions('tasks.write')
  createTask(@Body() body: CreateTaskRequest, @CurrentUser() actor: AuthUser) {
    return this.tasksService.createTask(body, actor);
  }

  @Patch(':id')
  @RequirePermissions('tasks.write')
  updateTask(
    @Param('id') id: string,
    @Body() body: UpdateTaskRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.tasksService.updateTask(id, body, actor);
  }

  @Post(':id/activate-control')
  @RequirePermissions('tasks.write')
  activateControlledWork(
    @Param('id') id: string,
    @Body() body: ActivateControlledTaskRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.tasksService.activateControlledTask(id, body, actor);
  }
}
