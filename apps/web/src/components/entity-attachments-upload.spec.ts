import {
  uploadEntityAttachment,
  type EntityAttachmentUploadDependencies,
  type UploadAttemptStorage,
} from './entity-attachments-upload';

type Fetcher = NonNullable<EntityAttachmentUploadDependencies['fetcher']>;

class MemoryStorage implements UploadAttemptStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const input = {
  file: new File(['signed quote bytes'], 'quote.pdf', {
    type: 'application/pdf',
    lastModified: 1_758_000_000_000,
  }),
  entityType: 'rfq',
  entityId: '20000000-0000-0000-0000-000000000001',
  entityLabel: 'RFQ-2026-0042',
  category: 'signed_document',
};

const attachment = {
  id: '30000000-0000-0000-0000-000000000001',
  fileName: 'quote.pdf',
  fileSize: 18,
  mimeType: 'application/pdf',
  category: 'signed_document',
  notes: null,
  uploadedBy: 'Sales manager',
  uploadedAt: '2026-09-23T09:00:00.000Z',
};

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function requestKey(call: [RequestInfo | URL, RequestInit?]): string | null {
  return new Headers(call[1]?.headers).get('Idempotency-Key');
}

describe('EntityAttachments upload recovery (BUG-206)', () => {
  it('retains one key through a lost response and a same-key retry', async () => {
    const storage = new MemoryStorage();
    const createKey = jest.fn(() => 'entity-attachment-stable-1');
    const fetcher = jest
      .fn<Promise<Response>, Parameters<Fetcher>>()
      .mockResolvedValueOnce(jsonResponse({ uploadResult: null }))
      .mockRejectedValueOnce(new TypeError('connection closed'))
      .mockResolvedValueOnce(jsonResponse({ uploadResult: null }))
      .mockResolvedValueOnce(jsonResponse(attachment));
    const dependencies = { fetcher, storage, createKey };

    await expect(
      uploadEntityAttachment(input, dependencies),
    ).rejects.toMatchObject({
      name: 'EntityAttachmentUploadError',
      stage: 'upload',
    });
    const retry = await uploadEntityAttachment(input, dependencies);

    expect(retry).toEqual({ attachment, recovered: false });
    expect(createKey).toHaveBeenCalledTimes(1);
    expect(requestKey(fetcher.mock.calls[1]!)).toBe('entity-attachment-stable-1');
    expect(requestKey(fetcher.mock.calls[3]!)).toBe('entity-attachment-stable-1');
  });

  it('finds the committed attachment before retrying after the response was lost', async () => {
    const storage = new MemoryStorage();
    let committed: typeof attachment | null = null;
    const fetcher = jest.fn<Promise<Response>, Parameters<Fetcher>>(
      async (_input, init) => {
        if (init?.method === 'POST') {
          committed = attachment;
          throw new TypeError('response lost after server commit');
        }
        return jsonResponse({ uploadResult: committed });
      },
    );

    await expect(
      uploadEntityAttachment(input, {
        fetcher,
        storage,
        createKey: () => 'entity-attachment-lost-response',
      }),
    ).rejects.toMatchObject({ stage: 'upload' });

    await expect(
      uploadEntityAttachment(input, {
        fetcher,
        storage,
        createKey: () => 'should-not-be-used',
      }),
    ).resolves.toEqual({ attachment, recovered: true });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(
      fetcher.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1);
  });

  it('coalesces rapid same-file submits while the result check is pending', async () => {
    const storage = new MemoryStorage();
    let resolveLookup!: (response: Response) => void;
    let markLookupStarted!: () => void;
    const lookupStarted = new Promise<void>((resolve) => {
      markLookupStarted = resolve;
    });
    const lookupResponse = new Promise<Response>((resolve) => {
      resolveLookup = resolve;
    });
    const fetcher = jest.fn<Promise<Response>, Parameters<Fetcher>>(
      (_input, init) => {
        if (init?.method === 'POST') {
          return Promise.resolve(jsonResponse(attachment));
        }
        markLookupStarted();
        return lookupResponse;
      },
    );
    const dependencies = {
      fetcher,
      storage,
      createKey: () => 'entity-attachment-rapid-click',
    };

    const first = uploadEntityAttachment(input, dependencies);
    const second = uploadEntityAttachment(input, dependencies);
    await lookupStarted;
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveLookup(jsonResponse({ uploadResult: null }));
    await expect(Promise.all([first, second])).resolves.toEqual([
      { attachment, recovered: false },
      { attachment, recovered: false },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1);
  });

  it('does not create when it cannot establish whether an earlier upload exists', async () => {
    const fetcher = jest
      .fn<Promise<Response>, Parameters<Fetcher>>()
      .mockResolvedValue(
        jsonResponse({ items: [], totalCount: 0 }),
      );

    await expect(
      uploadEntityAttachment(input, {
        fetcher,
        storage: new MemoryStorage(),
        createKey: () => 'entity-attachment-old-api',
      }),
    ).rejects.toMatchObject({ stage: 'lookup' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.method).toBeUndefined();
  });
});
