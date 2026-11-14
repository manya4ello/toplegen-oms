import { redirect } from 'next/navigation';

export default async function InboxThreadDeepLink({
  params,
}: {
  params: Promise<{ threadId: string }>;
}) {
  const { threadId } = await params;
  // Legacy deep-link path. The thread workspace now renders in-place inside
  // the 4-pane shell at `/app/inbox?thread=<id>` (FEAT-078 v2). Keep this
  // redirect so existing links from RFQs / notifications keep working.
  redirect(`/app/inbox?thread=${encodeURIComponent(threadId)}`);
}
