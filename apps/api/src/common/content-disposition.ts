/**
 * Content-Disposition for a stored file that the browser should save under the
 * name it was uploaded with.
 *
 * A plain `filename="..."` cannot carry a name outside ASCII. Percent-escapes
 * inside it are decoded by Chrome but shown literally by Firefox and Safari, so
 * a contract uploaded as "Договор 220526-DEL.pdf" was saved there as
 * "%D0%94%D0%BE%D0%B3%D0%BE%D0%B2%D0%BE%D1%80%20220526-DEL.pdf" (FEAT-143).
 *
 * RFC 6266 carries the real name in `filename*`, encoded per RFC 8187, and
 * keeps `filename` as a printable-ASCII fallback for clients that cannot read
 * `filename*`. Current browsers all read `filename*` and prefer it.
 */
export function attachmentContentDisposition(fileName: string): string {
  return `attachment; filename="${asciiFallback(fileName)}"; filename*=UTF-8''${encodeRfc8187(fileName)}`;
}

/**
 * Printable ASCII only. A quote or backslash could end the quoted string, and a
 * percent sign would be read by Chrome as the start of an escape.
 */
function asciiFallback(fileName: string): string {
  return fileName.replace(/[^\x20-\x7e]|["\\%]/g, '_');
}

function encodeRfc8187(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
