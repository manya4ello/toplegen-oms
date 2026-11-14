const cookiesMock = jest.fn();
jest.mock('server-only', () => ({}), { virtual: true });
jest.mock('next/headers', () => ({ cookies: () => cookiesMock() }));
jest.mock('@/lib/api', () => ({ getServerApiUrl: () => 'http://api.example.test' }));

import { NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME } from '@/lib/session';
import { GET } from './route';

// Fixed transport sample, not a valid Office document: ZIP signature followed
// by invalid UTF-8 must survive the actual route without a text round trip.
const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80, 0xc3, 0x28, 0xfe]);

describe('BUG-167 dedicated file transport', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    cookiesMock.mockReset();
    cookiesMock.mockResolvedValue({
      get: (name: string) => name === SESSION_COOKIE_NAME ? { value: 'fixture-session' } : undefined,
    });
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['DOCX', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['XLSX', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['PPTX', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['PDF', 'application/pdf'],
  ])('preserves exact %s transport bytes, security and disposition without private headers', async (_format, contentType) => {
    const csp = "sandbox; default-src 'none'; img-src data:";
    const disposition = 'attachment; filename="transport-fixture.bin"';
    fetchMock.mockResolvedValue(new Response(zipBytes, {
      headers: {
        'content-type': contentType,
        'content-disposition': disposition,
        'content-security-policy': csp,
        'x-content-type-options': 'nosniff',
        'set-cookie': 'upstream-private=hidden; HttpOnly',
        authorization: 'Bearer upstream-private',
        'x-auth-client-proof': 'private-proof',
        'x-auth-client-ip': '203.0.113.99',
      },
    }));
    const path = ['documents', 'fixture-id', 'download'];
    const request = new NextRequest(`http://web.example.test/api/document-generation/${path.join('/')}`);

    const response = await GET(request, { params: Promise.resolve({ path }) });

    expect(new Uint8Array(await response.arrayBuffer())).toEqual(zipBytes);
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(response.headers.get('content-security-policy')).toBe(csp);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    for (const header of ['set-cookie', 'authorization', 'x-auth-client-proof', 'x-auth-client-ip']) {
      expect(response.headers.get(header)).toBeNull();
    }
  });
});
