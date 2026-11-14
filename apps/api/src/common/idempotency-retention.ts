export const PRIVATE_REPLAY_REDACTED = { retention: 'private-replay-redacted/v1' } as const;
export function isPrivateReplayRedacted(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { retention?: unknown }).retention === PRIVATE_REPLAY_REDACTED.retention;
}
const noEffectFailures = new WeakSet<object>();
/** Only call at a known pre-effect rejection point, never around a whole writer. */
export function noIdempotencyEffect<T extends Error>(error: T): T {
  noEffectFailures.add(error);
  return error;
}
/** HTTP status alone says nothing about whether a business effect committed. */
export function isKnownNoEffectFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null && noEffectFailures.has(error);
}
