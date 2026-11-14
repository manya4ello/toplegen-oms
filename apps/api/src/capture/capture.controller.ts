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
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { parsePaginationParams } from '../common/pagination';
import { CaptureService } from './capture.service';
import type {
  CaptureActor,
  CaptureListQuery,
  CaptureMetricsQuery,
  CaptureReceiveInput,
  ClassifyCaptureInput,
  EnsureControlledCaptureInput,
  FreezeCaptureBaselineInput,
  LinkCaptureOperationalInput,
  MarkCaptureEscapedInput,
  RecordCaptureInterventionInput,
  VisibleCaptureFailureInput,
} from './capture.types';

function humanActor(user: AuthUser): CaptureActor {
  return {
    actorType: 'human',
    actorId: user.id,
    actorName: user.displayName,
    actorRoleCode: user.roles[0] ?? null,
    canOverseeTasks: user.permissions.includes('tasks.oversee'),
  };
}

@Controller('captures')
@UseGuards(AuthGuard, PermissionsGuard)
export class CaptureController {
  constructor(private readonly captureService: CaptureService) {}

  @Post('reserve')
  @RequirePermissions('inbox.write')
  reserve(@Body() body: CaptureReceiveInput, @CurrentUser() actor: AuthUser) {
    if (!['file', 'phone', 'offline'].includes(body.sourceType)) {
      throw new BadRequestException(
        'Public capture reservation only supports file, phone, or offline sources',
      );
    }
    const namespace = `manual:${actor.id}`;
    return this.captureService.receive(
      {
        ...body,
        sourceChannel: namespace,
        dedupNamespace: namespace,
        sourceRunId: undefined,
      },
      humanActor(actor),
    );
  }

  @Get('metrics')
  @RequirePermissions('tasks.oversee')
  metrics(
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('sourceType') sourceType?: CaptureMetricsQuery['sourceType'],
  ) {
    return this.captureService.getLiveMetrics({ from, to, sourceType });
  }

  @Post('baselines')
  @RequirePermissions('tasks.oversee')
  freezeBaseline(
    @Body() body: FreezeCaptureBaselineInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.freezeBaseline(body, actor);
  }

  @Get('baselines/:id')
  @RequirePermissions('tasks.oversee')
  getBaseline(@Param('id') id: string) {
    return this.captureService.getBaseline(id);
  }

  @Get()
  @RequirePermissions('inbox.read')
  list(
    @CurrentUser() actor: AuthUser,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('sourceType') sourceType?: CaptureListQuery['sourceType'],
    @Query('disposition') disposition?: CaptureListQuery['disposition'],
    @Query('actionability') actionability?: CaptureListQuery['actionability'],
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.captureService.list(
      {
        limit,
        offset,
        sourceType,
        disposition,
        actionability,
        from,
        to,
      },
      actor,
    );
  }

  @Patch(':id/classification')
  @RequirePermissions('inbox.write')
  classify(
    @Param('id') id: string,
    @Body() body: ClassifyCaptureInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.classify(id, body, humanActor(actor));
  }

  @Post(':id/fail-visible')
  @RequirePermissions('inbox.write', 'tasks.write')
  failVisible(
    @Param('id') id: string,
    @Body() body: VisibleCaptureFailureInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.markVisibleFailure(id, body, humanActor(actor));
  }

  @Post(':id/operational-links')
  @RequirePermissions('inbox.write')
  linkOperational(
    @Param('id') id: string,
    @Body() body: LinkCaptureOperationalInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.linkOperational(id, body, humanActor(actor));
  }

  @Post(':id/control')
  @RequirePermissions('inbox.write', 'tasks.write')
  control(
    @Param('id') id: string,
    @Body() body: EnsureControlledCaptureInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.ensureControlled(id, body, humanActor(actor));
  }

  @Post(':id/interventions')
  @RequirePermissions('tasks.oversee')
  intervention(
    @Param('id') id: string,
    @Body() body: RecordCaptureInterventionInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.recordIntervention(id, body, humanActor(actor));
  }

  @Post(':id/escaped')
  @RequirePermissions('tasks.oversee')
  escaped(
    @Param('id') id: string,
    @Body() body: MarkCaptureEscapedInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.captureService.markEscaped(id, body, humanActor(actor));
  }

  @Get(':id')
  @RequirePermissions('inbox.read')
  detail(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.captureService.getDetail(id, actor);
  }
}
