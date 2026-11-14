import { getServerApiUrl } from './api';

// Deliberately used only by the two legacy BUG-161 mutations. Never retries.
export async function legacyMutationPost(path: string, token: string, body: unknown) {
  const response = await fetch(`${getServerApiUrl()}${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(15_000),
  });
  const data: unknown = await response.json();
  return { status: response.status, ok: response.ok, data };
}
