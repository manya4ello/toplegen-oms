import type { ControlledWorkItem } from '@/lib/domain';

export function isBulkCompletable(item: ControlledWorkItem): boolean {
  return !item.correctiveAction && item.controlVersion >= 1 && ['open', 'in_progress'].includes(item.status);
}
