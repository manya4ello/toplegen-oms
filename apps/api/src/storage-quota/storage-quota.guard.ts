import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { StorageQuotaService } from './storage-quota.service';

@Injectable()
export class StorageQuotaGuard implements CanActivate {
  constructor(private readonly storageQuota: StorageQuotaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const fileSize: number = request.body?.fileSize ?? 0;
    if (fileSize > 0) {
      await this.storageQuota.checkAndReserve(fileSize);
    }
    return true;
  }
}
