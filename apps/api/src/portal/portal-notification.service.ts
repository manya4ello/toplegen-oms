import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TelegramBindingService } from '../messenger/telegram-binding.service';

@Injectable()
export class PortalNotificationService {
  private readonly logger = new Logger(PortalNotificationService.name);


  constructor(private readonly prismaService: PrismaService, @Optional() private readonly bindings?: TelegramBindingService) {}

  /**
   * Notify portal users linked to the given company when a sales order
   * changes status. Only fires if the status actually changed.
   */
  async notifyOrderStatusChange(opts: {
    tenantId: string;
    companyId: string | null;
    orderNo: string;
    oldStatus: string;
    newStatus: string;
  }): Promise<void> {
    if (!opts.companyId || opts.oldStatus === opts.newStatus) return;
    if (!this.prismaService.connectionEnabled || !this.bindings) return;

    let recipients: { id: string; telegramChatId: string | null; lang: string }[];
    try {
      recipients = await this.prismaService.portalUserTenant.findMany({
        where: {
          tenantId: opts.tenantId,
          companyId: opts.companyId,
          status: 'active',
          telegramChatId: { not: null },
          telegramVerifiedAt: { not: null },
        },
        select: { id: true, telegramChatId: true, lang: true },
      });
    } catch (err) {
      this.logger.warn(`Failed to query portal recipients: ${String(err)}`);
      return;
    }

    if (recipients.length === 0) return;

    const label = STATUS_LABELS[opts.newStatus] ?? opts.newStatus;
    for (const r of recipients) {
      if (!r.telegramChatId) continue;
      const text = buildMessage(opts.orderNo, label, opts.newStatus, r.lang);
      await this.bindings.sendVerified(opts.tenantId, r.id, opts.companyId, text);
    }
  }
}

const STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  confirmed: 'Confirmed',
  partially_sourced: 'Partially Sourced',
  fully_sourced: 'Fully Sourced',
  partially_fulfilled: 'Partially Fulfilled',
  fulfilled: 'Fulfilled',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

function buildMessage(orderNo: string, label: string, status: string, lang: string): string {
  if (lang === 'ru') {
    return `📦 <b>Заказ ${orderNo}</b>\nСтатус изменён: <b>${label}</b>`;
  }
  if (lang === 'he') {
    return `📦 <b>הזמנה ${orderNo}</b>\nסטטוס עודכן: <b>${label}</b>`;
  }
  return `📦 <b>Order ${orderNo}</b>\nStatus updated: <b>${label}</b>`;
}
