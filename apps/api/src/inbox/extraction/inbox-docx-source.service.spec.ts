import { InboxDocxSourceService } from './inbox-docx-source.service';
import { DOCX_MIME_TYPE } from '../../common/bounded-docx-admission';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function crc32(data: Buffer): number {
  let value = 0xffffffff;
  for (const byte of data) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function docx(body: string, extra: Array<[string, string]> = [], namespace = WORD): Buffer {
  const entries: Array<[string, string]> = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<w:document xmlns:w="${namespace}"><w:body>${body}</w:body></w:document>`], ...extra,
  ];
  const locals: Buffer[] = []; const directory: Buffer[] = []; let offset = 0;
  for (const [path, xml] of entries) {
    const name = Buffer.from(path); const data = Buffer.from(xml); const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length); local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); name.copy(local, 30);
    const row = Buffer.alloc(46 + name.length); row.writeUInt32LE(0x02014b50); row.writeUInt16LE(20, 4); row.writeUInt16LE(20, 6);
    row.writeUInt32LE(crc, 16); row.writeUInt32LE(data.length, 20); row.writeUInt32LE(data.length, 24);
    row.writeUInt16LE(name.length, 28); row.writeUInt32LE(offset, 42); name.copy(row, 46);
    locals.push(local, data); directory.push(row); offset += local.length + data.length;
  }
  const central = Buffer.concat(directory); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

describe('Inbox bounded DOCX native source', () => {
  const service = new InboxDocxSourceService();
  const extract = (bytes: Buffer, options = {}) => service.extractNative('quote.docx', DOCX_MIME_TYPE, bytes, options);

  it('preserves Cyrillic/Hebrew/emoji and SKU split runs with exact UTF-16 evidence offsets', async () => {
    const result = await extract(docx(`<w:p>${run('SKU-')}${run('АБ12 שלום 😀')}</w:p>`));
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') throw new Error('Expected supported native document');
    expect(result.text).toBe('SKU-АБ12 שלום 😀\n');
    expect(result.nativeCoverage).toBe('complete');
    expect(result.segments.filter((segment) => segment.kind === 'literal').map((segment) => result.text.slice(segment.start, segment.end)).join('')).toBe('SKU-АБ12 שלום 😀');
    expect(result.segments).toContainEqual({ start: result.text.length - 1, end: result.text.length, kind: 'scaffold' });
    expect(result.segments.every((segment) => !('page' in segment) && !('sheet' in segment) && !('cell' in segment))).toBe(true);
  });
  it('separates real adjacent quantity/price table cells with newline scaffolds', async () => {
    const result = await extract(docx(`<w:tbl><w:tr><w:tc><w:p>${run('12')}</w:p></w:tc><w:tc><w:p>${run('34.50')}</w:p></w:tc></w:tr></w:tbl>`));
    if (result.status !== 'succeeded') throw new Error('Expected table extraction');
    expect(result.text).toBe('12\n\n34.50\n\n\n');
    const literals = result.segments.filter((segment) => segment.kind === 'literal');
    expect(literals.map((segment) => result.text.slice(segment.start, segment.end))).toEqual(['12', '34.50']);
    expect(result.segments.filter((segment) => segment.kind === 'scaffold').every((segment) => /^\n+$/.test(result.text.slice(segment.start, segment.end)))).toBe(true);
  });
  it('uses namespace URIs including strict aliases and decodes only standard XML entities', async () => {
    const result = await extract(docx(`<w:p>${run('A&amp;B &#x1f600; &lt;C&gt;')}</w:p>`, [], 'http://purl.oclc.org/ooxml/wordprocessingml/main'));
    expect(result).toMatchObject({ status: 'succeeded', text: 'A&B 😀 <C>\n', nativeCoverage: 'complete' });
  });
  it('omits field instructions and cached results, deleted text, directly hidden runs and drawing text', async () => {
    const body = `<w:p>${run('visible')}` +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>INSTRUCTION</w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run('CACHED') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      `<w:fldSimple w:instr="DATE">${run('SIMPLE')}</w:fldSimple><w:del>${run('DELETED')}</w:del>` +
      `<w:r>${'<w:rPr><w:vanish/></w:rPr>'}<w:t>HIDDEN</w:t></w:r><w:r><w:drawing>${run('DRAWING')}</w:drawing></w:r></w:p>`;
    const result = await extract(docx(body));
    expect(result).toMatchObject({ status: 'succeeded', text: 'visible\n', nativeCoverage: 'partial' });
  });
  it('recognizes direct hidden properties even when maliciously placed after text and respects false', async () => {
    const result = await extract(docx('<w:p><w:r><w:t>late-hidden</w:t><w:rPr><w:vanish/></w:rPr></w:r><w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>visible</w:t></w:r></w:p>'));
    expect(result).toMatchObject({ status: 'succeeded', text: 'visible\n', nativeCoverage: 'partial' });
  });
  it('omits tracked-deleted table rows and cells before literals become eligible', async () => {
    const deletedRow = '<w:tr><w:trPr><w:del w:id="1" w:author="review"/></w:trPr><w:tc><w:p>' + run('DELETED-SKU') + '</w:p></w:tc></w:tr>';
    const deletedCell = '<w:tc><w:tcPr><w:cellDel w:id="2"/></w:tcPr><w:p>' + run('DELETED-CELL') + '</w:p></w:tc>';
    const keptCell = '<w:tc><w:p>' + run('KEPT-SKU') + '</w:p></w:tc>';
    const result = await extract(docx(`<w:tbl>${deletedRow}<w:tr>${deletedCell}${keptCell}</w:tr></w:tbl>`));
    expect(result).toMatchObject({ status: 'succeeded', text: 'KEPT-SKU\n\n\n', nativeCoverage: 'partial' });
    if (result.status !== 'succeeded') throw new Error('Expected bounded table extraction');
    expect(result.coverageReasons).toContain('deleted_text');
    expect(result.segments.filter((segment) => segment.kind === 'literal').map((segment) => result.text.slice(segment.start, segment.end))).toEqual(['KEPT-SKU']);
  });
  it.each([
    '<w:tbl><w:tr><w:tc><w:p>' + run('LATE-DELETED-ROW') + '</w:p></w:tc><w:trPr><w:del/></w:trPr></w:tr></w:tbl>',
    '<w:tbl><w:tr><w:tc><w:p>' + run('LATE-DELETED-CELL') + '</w:p><w:tcPr><w:cellDel/></w:tcPr></w:tc></w:tr></w:tbl>',
  ])('refuses late table properties without returning earlier literal fragments: %s', async (body) => {
    const result = await extract(docx(body));
    expect(result).toMatchObject({ status: 'needs_manual', failureCode: 'DOCX_INVALID' });
    expect(result).not.toHaveProperty('text');
    expect(result).not.toHaveProperty('segments');
  });
  it.each([
    '<w:rPr><w:t>HIDDEN-SKU</w:t></w:rPr>',
    '<w:p><w:r><w:rPr><w:unknownProperty>HIDDEN-SKU</w:unknownProperty></w:rPr></w:r></w:p>',
    '<w:p><w:r><w:rPr><w:unknownProperty/></w:rPr></w:r></w:p>',
  ])('keeps unsupported property shape/scalar relevance unknown without emitting it: %s', async (body) => {
    const result = await extract(docx(body));
    expect(result.status).toBe('succeeded');
    if (result.status !== 'succeeded') throw new Error('Expected admitted bounded XML');
    expect(result.text).not.toContain('HIDDEN-SKU');
    expect(result.nativeCoverage).toBe('unknown');
    expect(result.coverageReasons).toContain('unsupported_content');
    expect(result.segments.every((segment) => segment.kind !== 'literal')).toBe(true);
  });
  it('preserves understood inert formatting and literal non-XML Unicode whitespace', async () => {
    const text = 'A\u00a0B\u2003C\u2028D';
    const body = `<w:p><w:pPr><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    expect(await extract(docx(body))).toMatchObject({ status: 'succeeded', text: text + '\n', nativeCoverage: 'complete' });
  });
  it('returns complete empty only for an understood empty main document', async () => {
    expect(await extract(docx(''))).toMatchObject({ status: 'succeeded', text: '', segments: [], nativeCoverage: 'complete' });
  });
  it('keeps image-only and omitted stories partial even when no literal text exists', async () => {
    expect(await extract(docx('<w:p><w:r><w:drawing/></w:r></w:p>', [['word/header1.xml', `<w:hdr xmlns:w="${WORD}"><w:p>${run('header')}</w:p></w:hdr>`]]))).toMatchObject({ status: 'succeeded', nativeCoverage: 'partial' });
  });
  it('marks unknown namespaces unknown and never extracts their descendants as facts', async () => {
    expect(await extract(docx(`<w:p><other:opaque xmlns:other="urn:unknown">${run('UNSUPPORTED')}</other:opaque>${run('supported')}</w:p>`))).toMatchObject({ status: 'succeeded', text: 'supported\n', nativeCoverage: 'unknown' });
  });
  it('marks styles and external relationships partial without fetching them', async () => {
    expect(await extract(docx(`<w:p>${run('native')}</w:p>`, [
      ['word/styles.xml', `<w:styles xmlns:w="${WORD}"/>`],
      ['word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.invalid/secret"/></Relationships>'],
    ]))).toMatchObject({ status: 'succeeded', nativeCoverage: 'partial' });
  });
  it.each([['wrong.doc', DOCX_MIME_TYPE], ['quote.docx', 'application/octet-stream'], ['quote.docx', `${DOCX_MIME_TYPE}; charset=utf-8`]])('refuses unsupported envelope %s %s without native text', async (name, mime) => {
    expect(await service.extractNative(name, mime, docx(''))).toMatchObject({ status: 'needs_manual', failureCode: 'DOCX_UNSUPPORTED' });
  });
  it('refuses output boundary+1 including paragraph scaffold, before returning any eligible text', async () => {
    const exact = 'x'.repeat(1_999_999);
    expect(await extract(docx(`<w:p>${run(exact)}</w:p>`))).toMatchObject({ status: 'succeeded' });
    const result = await extract(docx(`<w:p>${run(exact + 'x')}</w:p>`));
    expect(result).toMatchObject({ status: 'needs_manual', failureCode: 'DOCX_RESOURCE_LIMIT', failureDetail: 'text_limit' });
    expect(result).not.toHaveProperty('text');
  });
  it('refuses pre-abort, exhausted budget and cancellation during yielded native work', async () => {
    const aborted = new AbortController(); aborted.abort();
    for (const options of [{ signal: aborted.signal }, { remainingBudgetMs: 0 }, { remainingBudgetMs: NaN }]) {
      expect(await extract(docx(''), options)).toMatchObject({ status: 'needs_manual', failureCode: 'DOCX_RESOURCE_LIMIT' });
    }
    const controller = new AbortController();
    const pending = extract(docx('<w:p/>'.repeat(30_000)), { signal: controller.signal });
    setImmediate(() => controller.abort());
    expect(await pending).toMatchObject({ status: 'needs_manual', failureCode: 'DOCX_RESOURCE_LIMIT' });
  });
});
