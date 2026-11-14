import { attachmentContentDisposition } from './content-disposition';

/** The name a browser that implements RFC 6266 saves the file under. */
function savedName(header: string): string {
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(header)?.[1];
  if (encoded === undefined) throw new Error(`no filename* in: ${header}`);
  return decodeURIComponent(encoded);
}

function plainName(header: string): string | undefined {
  return /filename="([^"]*)"/.exec(header)?.[1];
}

describe('attachmentContentDisposition', () => {
  it('saves a Cyrillic contract under its own name', () => {
    expect(
      savedName(attachmentContentDisposition('Договор 220526-DEL.pdf')),
    ).toBe('Договор 220526-DEL.pdf');
  });

  it('saves a Hebrew file under its own name', () => {
    expect(savedName(attachmentContentDisposition('חוזה חתום.pdf'))).toBe(
      'חוזה חתום.pdf',
    );
  });

  it('keeps percent-escapes out of the plain filename, which Firefox and Safari show literally', () => {
    expect(
      plainName(attachmentContentDisposition('Договор 220526-DEL.pdf')),
    ).toBe('_______ 220526-DEL.pdf');
  });

  it('leaves an ASCII name unchanged in both parameters', () => {
    expect(attachmentContentDisposition('contract-2026.pdf')).toBe(
      `attachment; filename="contract-2026.pdf"; filename*=UTF-8''contract-2026.pdf`,
    );
  });

  it('cannot be ended early by a quote or a backslash in the name', () => {
    const name = 'a"; filename="evil.exe\\.pdf';
    const header = attachmentContentDisposition(name);

    expect(header.split('"')).toHaveLength(3);
    expect(savedName(header)).toBe(name);
  });

  it('escapes the characters RFC 8187 does not allow bare', () => {
    expect(attachmentContentDisposition("O'Brien (copy)*!.pdf")).toContain(
      "filename*=UTF-8''O%27Brien%20%28copy%29%2A%21.pdf",
    );
  });

  it('cannot start a new header line', () => {
    expect(
      attachmentContentDisposition('a\r\nSet-Cookie: session=x.pdf'),
    ).not.toMatch(/[\r\n]/);
  });
});
