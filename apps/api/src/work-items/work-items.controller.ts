import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { parsePaginationParams } from '../common/pagination';
import {
  TASK_STATUSES,
  TASK_WAITING_PARTY_TYPES,
  type TaskStatus,
  type TaskWaitingPartyType,
} from '../tasks/tasks.types';
import { WorkItemsService } from './work-items.service';
import type { WorkItemsQuery, WorkScope } from './work-items.types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = new Set<TaskStatus>(TASK_STATUSES);
const WAITING_PARTIES = new Set<TaskWaitingPartyType>(TASK_WAITING_PARTY_TYPES);

function booleanQuery(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequestException('Boolean filters must be true or false');
}

interface RawWorkItemsQuery {
  limit?: string;
  offset?: string;
  scope?: string;
  status?: string;
  process?: string;
  responsibleRole?: string;
  responsibleUser?: string;
  company?: string;
  dueFrom?: string;
  dueTo?: string;
  from?: string;
  to?: string;
  waitingParty?: string;
  exception?: string;
  stale?: string;
  search?: string;
}

function parseWorkItemsQuery(raw: RawWorkItemsQuery): WorkItemsQuery {
  const { limit, offset } = parsePaginationParams(raw.limit, raw.offset);
  const scope = (raw.scope ?? 'mine') as WorkScope;
  if (!['mine', 'all'].includes(scope))
    throw new BadRequestException('scope must be mine or all');

  const status = raw.status
    ? (raw.status.split(',').filter(Boolean) as TaskStatus[])
    : undefined;
  if (status?.some((value) => !STATUSES.has(value))) {
    throw new BadRequestException('status contains an unsupported value');
  }

  const dueFrom = raw.dueFrom ?? raw.from;
  const dueTo = raw.dueTo ?? raw.to;
  if ((dueFrom && !DATE_RE.test(dueFrom)) || (dueTo && !DATE_RE.test(dueTo))) {
    throw new BadRequestException(
      'dueFrom and dueTo must be in YYYY-MM-DD format',
    );
  }

  const waitingPartyType = raw.waitingParty as TaskWaitingPartyType | undefined;
  if (waitingPartyType && !WAITING_PARTIES.has(waitingPartyType)) {
    throw new BadRequestException('waitingParty contains an unsupported value');
  }

  return {
    limit,
    offset,
    scope,
    status,
    processKey: raw.process,
    responsibleRoleCode: raw.responsibleRole,
    responsibleUserId: raw.responsibleUser,
    companyId: raw.company,
    dueFrom,
    dueTo,
    waitingPartyType,
    exception: booleanQuery(raw.exception),
    stale: booleanQuery(raw.stale),
    search: raw.search,
  };
}

@Controller('work-items')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('tasks.read')
export class WorkItemsController {
  constructor(private readonly workItemsService: WorkItemsService) {}

  @Get()
  getWorkItems(
    @CurrentUser() actor: AuthUser,
    @Query() rawQuery: RawWorkItemsQuery,
  ) {
    return this.workItemsService.getWorkItems(
      actor,
      parseWorkItemsQuery(rawQuery),
    );
  }
}
