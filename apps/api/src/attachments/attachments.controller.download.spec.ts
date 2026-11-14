import { AttachmentsController } from './attachments.controller';
import type { AuthUser } from '../auth/auth.types';

const actor = { id: 'user-1', tenantId: 'tenant-1', permissions: [] } as unknown as AuthUser;

function response() {
  const headers: Record<string, string> = {};
  const res = {
    headers,
    setHeader: jest.fn((name: string, value: string) => void (headers[name] = value)),
    send: jest.fn(),
    status: jest.fn(),
    json: jest.fn(),
  };
  res.status.mockReturnValue(res);
  return res;
}

// An uploaded file is always saved, never rendered by the browser in the
// application's origin, whatever type the uploader claimed.
describe('attachment download is always a download', () => {
  const download = async (file: { mimeType: string; fileName: string; buffer: Buffer } | null) => {
    const getBinary = jest.fn().mockResolvedValue(file);
    const controller = new AttachmentsController({ getBinary } as never, {} as never);
    const res = response();
    await controller.downloadAttachment('attachment-1', res as never, actor);
    expect(getBinary).toHaveBeenCalledWith('attachment-1', actor);
    return res;
  };

  it.each(['text/html', 'image/svg+xml', 'application/pdf', 'application/xhtml+xml'])(
    'serves %s as an attachment with the original name and the exact bytes',
    async (mimeType) => {
      const buffer = Buffer.from('<script>document.cookie</script>');
      const res = await download({ mimeType, fileName: 'Договор 220526-DEL.html', buffer });

      expect(res.headers['Content-Type']).toBe(mimeType);
      expect(res.headers['Content-Disposition']).toMatch(/^attachment; filename="/);
      expect(res.headers['Content-Disposition']).toContain(
        `filename*=UTF-8''${encodeURIComponent('Договор 220526-DEL.html')}`,
      );
      expect(res.headers['Content-Disposition']).not.toMatch(/inline/i);
      expect(res.send).toHaveBeenCalledWith(buffer);
    },
  );

  it('answers 404 without any file headers when the bytes are gone', async () => {
    const res = await download(null);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });
});
