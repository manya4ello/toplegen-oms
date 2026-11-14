import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { TenantContextService } from '../common/tenant-context.service';

export interface SseEvent {
  tenantId: string;
  event: 'alerts_count' | 'inbox_new' | 'ping';
  data: Record<string, unknown>;
}

@Injectable()
export class SseService {
  private readonly subject = new Subject<SseEvent>();

  readonly events$ = this.subject.asObservable();

  constructor(private readonly tenantContext: TenantContextService) {}

  emit(event: Omit<SseEvent, 'tenantId'>): void {
    const tenantId = this.tenantContext.getTenantId();
    this.subject.next({ ...event, tenantId });
  }

  emitAlertsCount(count: number): void {
    const tenantId = this.tenantContext.getTenantId();
    this.subject.next({ tenantId, event: 'alerts_count', data: { count } });
  }

  emitInboxNew(count: number, threadId?: string): void {
    const tenantId = this.tenantContext.getTenantId();
    this.subject.next({ tenantId, event: 'inbox_new', data: { count, threadId } });
  }
}
