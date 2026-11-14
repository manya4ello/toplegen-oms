'use client';

import { Error500 } from '@/components/error-page';

export default function InternalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <Error500 onRetry={reset} requestId={error.digest} />;
}
