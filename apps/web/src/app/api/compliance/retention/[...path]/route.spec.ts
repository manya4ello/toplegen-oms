import { cookies } from 'next/headers';
import { apiFetch } from '@/lib/api';
import { POST } from './route';
jest.mock('next/headers', () => ({ cookies: jest.fn() }));
jest.mock('@/lib/api', () => ({ apiFetch: jest.fn(), ApiError: class extends Error {} }));
const reportId = '00000000-0000-4000-8000-000000000001';
beforeEach(() => {
  jest.mocked(cookies).mockResolvedValue({ get: () => ({ value: 'synthetic-session' }) } as never);
  jest.mocked(apiFetch).mockReset().mockResolvedValue({ mode: 'active' });
});
it('forwards exact reviewed report activation without supplying owner confirmation itself', async () => {
  const body = { policyVersion: '2026-10-22/v1', reportId, ownerConfirmed: true };
  const response = await POST(new Request('http://localhost/api/compliance/retention/execution/activate', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ path: ['execution', 'activate'] }) });
  expect(response.status).toBe(200);
  expect(apiFetch).toHaveBeenCalledWith('/retention-policy/execution/activate', expect.objectContaining({ method: 'POST', body: JSON.stringify(body) }));
  const absent = { policyVersion: '2026-10-22/v1', reportId };
  await POST(new Request('http://localhost/api/compliance/retention/execution/activate', { method: 'POST', body: JSON.stringify(absent) }), { params: Promise.resolve({ path: ['execution', 'activate'] }) });
  expect(apiFetch).toHaveBeenLastCalledWith('/retention-policy/execution/activate', expect.objectContaining({ body: JSON.stringify(absent) }));
});
it('denies unauthenticated activation before touching the API', async () => {
  jest.mocked(cookies).mockResolvedValue({ get: () => undefined } as never);
  const response = await POST(new Request('http://localhost/api/compliance/retention/execution/activate', { method: 'POST', body: '{}' }), { params: Promise.resolve({ path: ['execution', 'activate'] }) });
  expect(response.status).toBe(401); expect(apiFetch).not.toHaveBeenCalled();
});
it('resumes only the supplied report and rejects unlisted execution actions', async () => {
  const body = { policyVersion: '2026-10-22/v1', reportId };
  await POST(new Request('http://localhost/api/compliance/retention/preview', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ path: ['preview'] }) });
  expect(apiFetch).toHaveBeenCalledWith('/retention-policy/preview', expect.objectContaining({ body: JSON.stringify(body) }));
  const response = await POST(new Request('http://localhost/api/compliance/retention/execution/force', { method: 'POST', body: '{}' }), { params: Promise.resolve({ path: ['execution', 'force'] }) });
  expect(response.status).toBe(404);
});
