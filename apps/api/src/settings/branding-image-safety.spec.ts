import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { assertBrandingImageValue } from './branding-image-safety';

const dataUrl = (mime: string, buffer: Buffer) => `data:${mime};base64,${buffer.toString('base64')}`;
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');

describe('branding image admission', () => {
  let png: Buffer;
  let jpeg: Buffer;
  let webp: Buffer;
  let gif: Buffer;

  beforeAll(async () => {
    const source = { create: { width: 20, height: 10, channels: 3 as const, background: '#336699' } };
    png = await sharp(source).png().toBuffer();
    jpeg = await sharp(source).jpeg().toBuffer();
    webp = await sharp(source).webp().toBuffer();
    gif = await sharp(source).gif().toBuffer();
  });

  it.each(['png', 'jpeg', 'webp', 'gif'] as const)('admits a real decodable %s unchanged', async (format) => {
    const fixtures = { png, jpeg, webp, gif };
    const value = dataUrl(`image/${format}`, fixtures[format]);
    await expect(assertBrandingImageValue('logoUrl', value)).resolves.toBeUndefined();
  });

  it('compares image MIME case-insensitively and retains opaque SVG envelopes', async () => {
    await expect(assertBrandingImageValue('logoUrl', dataUrl('IMAGE/PNG', png))).resolves.toBeUndefined();
    await expect(assertBrandingImageValue('stampUrl', dataUrl('IMAGE/SVG+XML', SVG))).resolves.toBeUndefined();
    // This branch deliberately makes no XML validity or sanitization claim.
    await expect(assertBrandingImageValue('stampUrl', dataUrl('image/svg+xml', Buffer.from('opaque'))))
      .resolves.toBeUndefined();
  });

  it('admits the default first frame of an animated GIF', async () => {
    const frames = Buffer.from([
      ...Array(4).fill([255, 0, 0]).flat(),
      ...Array(4).fill([0, 0, 255]).flat(),
    ]);
    const animated = await sharp(frames, {
      raw: { width: 2, height: 4, channels: 3, pageHeight: 2 },
    }).gif().toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(2);
    await expect(assertBrandingImageValue('logoUrl', dataUrl('image/gif', animated))).resolves.toBeUndefined();
  });

  it('rejects JPEG pixel truncation even when its metadata remains readable', async () => {
    const scanStart = jpeg.indexOf(Buffer.from([0xff, 0xda]));
    expect(scanStart).toBeGreaterThan(0);
    const pixelStart = scanStart + 2 + jpeg.readUInt16BE(scanStart + 2);
    const truncated = jpeg.subarray(0, pixelStart + 2);
    await expect(sharp(truncated).metadata()).resolves.toMatchObject({ format: 'jpeg', width: 20, height: 10 });
    await expect(sharp(truncated, { failOn: 'warning' }).raw().toBuffer()).rejects.toThrow();
    await expect(assertBrandingImageValue('stampUrl', dataUrl('image/jpeg', truncated))).rejects.toMatchObject({
      status: 400,
      response: { code: 'BRANDING_IMAGE_INVALID', field: 'stampUrl' },
    });
  });

  it('rejects a real raster above the 20,000,000 pixel ceiling', async () => {
    const oversized = await sharp({
      create: { width: 5000, height: 4001, channels: 3, background: '#336699' },
    }).png().toBuffer();
    const value = dataUrl('image/png', oversized);
    expect(value.length).toBeLessThan(1400 * 1024);
    await expect(sharp(oversized).metadata()).resolves.toMatchObject({ width: 5000, height: 4001 });
    await expect(assertBrandingImageValue('logoUrl', value)).rejects.toMatchObject({ status: 400 });
  });

  it('rejects actual JPEG bytes labeled PNG and random bytes labeled JPEG', async () => {
    for (const value of [dataUrl('image/png', jpeg), dataUrl('image/jpeg', Buffer.from('random bytes'))]) {
      await expect(assertBrandingImageValue('logoUrl', value)).rejects.toMatchObject({ status: 400 });
    }
  });

  it.each([
    'data:text/html;base64,PGh0bWw+PC9odG1sPg==',
    'data:application/xml;base64,PHgvPg==',
    'data:;base64,PHgvPg==',
    'data:image/svg+xml,PHgvPg==',
    'data:image/svg+xml;charset=utf-8;base64,PHgvPg==',
    'data:image/svg+xml;base64,',
    'data:image/svg+xml;base64,PHgvPg$=',
    'data:image/svg+xml;base64,PHgvPg=',
    'data:image/svg+xml;base64,PHgvPg===',
    'data:image/svg+xml;base64,PHgvPg==garbage',
    'data:image/svg+xml;base64,Zh==',
    'data:image/svg+xml;base64,PHgvPg',
  ])('rejects a malformed or unsupported data envelope: %s', async (value) => {
    await expect(assertBrandingImageValue('stampUrl', value)).rejects.toMatchObject({
      status: 400,
      response: { code: 'BRANDING_IMAGE_INVALID', field: 'stampUrl' },
    });
  });

  it.each([
    'http://example.test/logo.png',
    'HTTPS://example.test/logo.png?version=2#brand',
    '/branding/logo%20name.png?v=2#brand',
  ])('admits a supported URL without fetching it: %s', async (value) => {
    await expect(assertBrandingImageValue('logoUrl', value)).resolves.toBeUndefined();
  });

  it.each([
    'javascript:alert(1)', 'file:///tmp/logo.png', 'blob:https://example.test/id',
    '//example.test/logo.png', 'https:\\example.test\\logo.png', '/\\example.test/logo.png',
    'https://example.test/logo\n.png', '/logo\u0000.png', 'https://', 'https://example.test:invalid/logo.png',
    'https:example.test/logo.png', '/logo%xx.png',
  ])('rejects unsupported or malformed URL syntax: %s', async (value) => {
    await expect(assertBrandingImageValue('logoUrl', value)).rejects.toMatchObject({ status: 400 });
  });

  it.each([undefined, null, ''])('preserves the existing absent/clear/empty value %s', async (value) => {
    await expect(assertBrandingImageValue('logoUrl', value)).resolves.toBeUndefined();
  });

  it.each([{}, [], 0, false])('rejects a supplied non-string value %j', async (value) => {
    await expect(assertBrandingImageValue('stampUrl', value)).rejects.toMatchObject({ status: 400 });
  });

  it('preserves the direct-service character cap', async () => {
    const atCap = `/${'a'.repeat(1400 * 1024 - 1)}`;
    await expect(assertBrandingImageValue('logoUrl', atCap)).resolves.toBeUndefined();
    await expect(assertBrandingImageValue('logoUrl', `${atCap}a`)).rejects.toMatchObject({ status: 400 });
  });

  it('does not reflect rejected content in its typed API error', async () => {
    const value = 'javascript:PRIVATE-BRANDING-INPUT';
    const error: unknown = await assertBrandingImageValue('logoUrl', value).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(BadRequestException);
    const response = (error as BadRequestException).getResponse();
    expect(response).toEqual({
      code: 'BRANDING_IMAGE_INVALID',
      field: 'logoUrl',
      message: expect.any(String),
    });
    expect(JSON.stringify(response)).not.toContain(value);
    expect(JSON.stringify(response)).not.toContain('PRIVATE-BRANDING-INPUT');
  });
});

describe('branding parser boundary', () => {
  it('never calls Sharp for HTML/SVG mislabeled PNG or for an admitted SVG envelope', async () => {
    const decoder = jest.fn(() => { throw new Error('Sharp must not receive this payload'); });
    jest.doMock('sharp', () => ({ __esModule: true, default: decoder }));
    try {
      await jest.isolateModulesAsync(async () => {
        const isolated = require('./branding-image-safety') as typeof import('./branding-image-safety');
        for (const body of [Buffer.from('<html>not PNG</html>'), SVG]) {
          await expect(isolated.assertBrandingImageValue('logoUrl', dataUrl('image/png', body)))
            .rejects.toMatchObject({ status: 400 });
        }
        await expect(isolated.assertBrandingImageValue('logoUrl', dataUrl('image/svg+xml', SVG)))
          .resolves.toBeUndefined();
        expect(decoder).not.toHaveBeenCalled();
      });
    } finally {
      jest.dontMock('sharp');
    }
  });
});
