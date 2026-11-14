import { CaptureControl } from '../../../inbox/_components/capture-control';
import { InboxCleanupPanel } from './inbox-cleanup-panel';

export function IntakeControlWorkspace({
  initialCaptureId,
  canCleanup,
}: {
  initialCaptureId?: string;
  canCleanup: boolean;
}) {
  return (
    <div className="space-y-5">
      <CaptureControl mode="control" initialCaptureId={initialCaptureId} />
      {canCleanup ? <InboxCleanupPanel /> : null}
    </div>
  );
}
