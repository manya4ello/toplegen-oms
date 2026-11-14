import type { ReturnWorkspace } from './returns.types';

export type ReturnRecord = ReturnWorkspace;

export const DEFAULT_RETURNS: ReturnRecord[] = [];

export function cloneDefaultReturns(): ReturnRecord[] {
  return structuredClone(DEFAULT_RETURNS);
}
