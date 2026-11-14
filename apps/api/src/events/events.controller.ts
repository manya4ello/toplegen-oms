import { Controller, HttpException, HttpStatus, Req, Sse, UseGuards } from '@nestjs/common';
import { interval, merge, Observable } from 'rxjs';
import { filter, finalize, map, share } from 'rxjs/operators';
import { AuthGuard } from '../auth/auth.guard';
import { AuditService } from '../users/audit.service';
import { SseConnectionLimitService } from './sse-connection-limit.service';
import { SseService } from './sse.service';

@Controller('events')
@UseGuards(AuthGuard)
export class EventsController {
  constructor(
    private readonly sseService: SseService,
    private readonly limitService: SseConnectionLimitService,
    private readonly auditService: AuditService,
  ) {}

  @Sse('stream')
  stream(@Req() req: any): Observable<MessageEvent> {
    const tenantId: string = req.user.tenantId;
    const userId: string = req.user.id;
    const userLogin: string | undefined = req.user.login;

    // FEAT-089: bound concurrent SSE streams per user and per tenant. Acquire
    // synchronously so we can throw 429 with proper status before the
    // Observable is even subscribed.
    if (!this.limitService.acquire(tenantId, userId)) {
      // Record a security signal — surfaced in Internal Dashboard.
      void this.auditService
        .recordEvent({
          actorUserId: userId,
          actorLogin: userLogin ?? null,
          action: 'auth.sse_blocked',
          entityType: 'auth_user',
          entityId: userId,
          entityLabel: userLogin ?? null,
          detail: { reason: 'connection_limit', snapshot: this.limitService.snapshot() },
        })
        .catch(() => undefined);
      throw new HttpException(
        {
          message: 'Too many concurrent SSE connections. Close other tabs and retry.',
          code: 'TOO_MANY_SSE_CONNECTIONS',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const heartbeat$ = interval(30_000).pipe(
      map(() => ({ type: 'ping', data: '{}' }) as unknown as MessageEvent),
    );

    const events$ = this.sseService.events$.pipe(
      filter((e) => e.tenantId === tenantId),
      map(({ event, data }) => ({ type: event, data: JSON.stringify(data) }) as unknown as MessageEvent),
    );

    return merge(events$, heartbeat$).pipe(
      finalize(() => this.limitService.release(tenantId, userId)),
      share(),
    );
  }
}
