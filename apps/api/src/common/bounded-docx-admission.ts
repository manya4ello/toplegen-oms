import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';
import { visitBoundedDocxZip } from './bounded-xlsx-admission';

export const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const DOCX_LIMITS = Object.freeze({
  uploadBytes: 25 * 1024 * 1024,
  zipEntries: 2_000,
  expandedBytes: 100 * 1024 * 1024,
  expansionRatio: 100,
  xmlPartBytes: 4 * 1024 * 1024,
  xmlTotalBytes: 16 * 1024 * 1024,
  elements: 200_000,
  depth: 64,
  attributes: 64,
  markupBytes: 16 * 1024,
  textUnits: 2_000_000,
  operationMs: 15_000,
});

// URI aliases match the installed Mammoth office-xml-reader, without invoking
// Mammoth's unbounded graph or resolving a relationship/reference.
export const DOCX_WORD_NAMESPACES: ReadonlySet<string> = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const OFFICE_RELATIONSHIPS = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
];
const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const MAIN_CONTENT_TYPE = `${DOCX_MIME_TYPE}.main+xml`;

export type DocxCoverageReason =
  | 'styles' | 'auxiliary_story' | 'images_or_drawings' | 'embedded_content'
  | 'external_relationships' | 'fields' | 'deleted_text' | 'hidden_text'
  | 'unsupported_content';
export type DocxCoverage = 'complete' | 'partial' | 'unknown';
export type DocxRefusalReason =
  | 'operation_budget' | 'zip_limit' | 'xml_part_limit' | 'xml_total_limit'
  | 'element_limit' | 'depth_limit' | 'attribute_limit' | 'markup_limit' | 'text_limit'
  | 'unsupported_encoding' | 'unsupported_container' | 'unsupported_routing'
  | 'invalid_zip' | 'invalid_xml' | 'invalid_envelope';

/** Safe finite metadata only; never put attacker-controlled XML/paths in errors. */
export class DocxAdmissionError extends Error {
  constructor(
    readonly outcome: 'resource_limit' | 'unsupported' | 'failed',
    readonly reason: DocxRefusalReason,
  ) {
    super(reason);
    this.name = 'DocxAdmissionError';
  }
}
function fail(reason: DocxRefusalReason, outcome: DocxAdmissionError['outcome'] = 'failed'): never {
  throw new DocxAdmissionError(outcome, reason);
}
export interface DocxParseOptions { signal?: AbortSignal; remainingBudgetMs?: number }
export interface DocxXmlAttribute { uri: string; local: string; value: string }
export type DocxXmlToken =
  | { type: 'open' | 'close'; uri: string; local: string; attributes: readonly DocxXmlAttribute[] }
  | { type: 'text'; text: string };

class DocxBudget {
  readonly deadline: number;
  constructor(readonly signal: AbortSignal | undefined, remainingBudgetMs: number) {
    const remaining = Number.isFinite(remainingBudgetMs) ? Math.max(0, remainingBudgetMs) : 0;
    this.deadline = performance.now() + Math.min(DOCX_LIMITS.operationMs, remaining);
    this.check();
  }
  check(): void {
    if (this.signal?.aborted || performance.now() >= this.deadline)
      fail('operation_budget', 'resource_limit');
  }
  async yield(): Promise<void> {
    this.check();
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.check();
  }
}

export interface AdmittedDocx {
  nativeCoverage: DocxCoverage;
  coverageReasons: DocxCoverageReason[];
  /** Reuses the admission's monotonic deadline; no new time allowance. */
  walkMain(visitor: (token: DocxXmlToken) => void): Promise<void>;
  checkBudget(): void;
}

function isXmlCharacter(code: number): boolean {
  return code === 9 || code === 10 || code === 13 ||
    (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff);
}
function validateCharacters(value: string): void {
  for (const point of value) if (!isXmlCharacter(point.codePointAt(0)!)) fail('invalid_xml');
}
function decodeEntities(value: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const chunks: string[] = [];
  let start = 0;
  for (let offset = value.indexOf('&'); offset !== -1; offset = value.indexOf('&', start)) {
    const end = value.indexOf(';', offset + 1);
    if (end < 0 || end - offset > 16) fail('invalid_xml');
    chunks.push(value.slice(start, offset));
    const entity = value.slice(offset + 1, end);
    if (Object.hasOwn(entities, entity)) chunks.push(entities[entity]!);
    else {
      if (!/^#(?:[0-9]{1,8}|x[0-9a-fA-F]{1,6})$/.test(entity)) fail('invalid_xml');
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      if (!isXmlCharacter(code)) fail('invalid_xml');
      chunks.push(String.fromCodePoint(code));
    }
    start = end + 1;
  }
  chunks.push(value.slice(start));
  return chunks.join('');
}
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?$/;
function expandedName(name: string, namespaces: ReadonlyMap<string, string>, attribute = false) {
  if (!NAME.test(name)) fail('invalid_xml');
  const colon = name.indexOf(':');
  const prefix = colon < 0 ? '' : name.slice(0, colon);
  const local = colon < 0 ? name : name.slice(colon + 1);
  if (prefix && !namespaces.has(prefix)) fail('invalid_xml');
  return { uri: attribute && !prefix ? '' : namespaces.get(prefix) ?? '', local };
}

/** Iterative, bounded XML tokenizer; no native document tree or reference walk. */
async function walkXml(
  xml: string,
  budget: DocxBudget,
  work: { elements: number },
  visitor: (token: DocxXmlToken) => void,
): Promise<void> {
  const stack: Array<{ name: string; uri: string; local: string; namespaces: Map<string, string> }> = [];
  const initialNamespaces = new Map([['xml', XML_NAMESPACE]]);
  let offset = 0;
  let roots = 0;
  let batches = 0;
  const emitText = async (text: string, cdata = false) => {
    if (!cdata && text.includes(']]>')) fail('invalid_xml');
    for (let start = 0; start < text.length;) {
      // Keep entities and UTF-16 surrogate pairs within one bounded batch.
      let end = Math.min(text.length, start + 4_096);
      if (!cdata && end < text.length) {
        const amp = text.lastIndexOf('&', end - 1);
        if (amp >= start && text.indexOf(';', amp) >= end) {
          const semi = text.indexOf(';', amp);
          if (semi < 0 || semi - amp > 16) fail('invalid_xml');
          end = amp === start ? semi + 1 : amp;
        }
      }
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      const raw = text.slice(start, end);
      validateCharacters(raw);
      // XML Misc permits literal S only, not JS whitespace or references that
      // happen to decode to S. Unicode whitespace remains ordinary text inside.
      if (!stack.length && /[^ \t\r\n]/.test(raw)) fail('invalid_xml');
      const decoded = cdata ? raw : decodeEntities(raw);
      if (stack.length) visitor({ type: 'text', text: decoded });
      start = end;
      budget.check();
      if (++batches % 64 === 0) await budget.yield();
    }
  };
  while (offset < xml.length) {
    budget.check();
    if (++batches % 128 === 0) await budget.yield();
    if (xml[offset] !== '<') {
      const next = xml.indexOf('<', offset);
      const end = next < 0 ? xml.length : next;
      await emitText(xml.slice(offset, end));
      offset = end;
      continue;
    }
    let end: number;
    if (xml.startsWith('<!--', offset)) {
      end = xml.indexOf('-->', offset + 4);
      if (end < 0 || xml.slice(offset + 4, end).includes('--') || xml.slice(offset + 4, end).endsWith('-')) fail('invalid_xml');
      end += 3;
    } else if (xml.startsWith('<![CDATA[', offset)) {
      if (!stack.length) fail('invalid_xml');
      const close = xml.indexOf(']]>', offset + 9);
      if (close < 0) fail('invalid_xml');
      end = close + 3;
      if (Buffer.byteLength(xml.slice(offset, end)) > DOCX_LIMITS.markupBytes) fail('markup_limit', 'resource_limit');
      await emitText(xml.slice(offset + 9, close), true);
    } else if (xml.startsWith('<?', offset)) {
      const close = xml.indexOf('?>', offset + 2);
      if (close < 0) fail('invalid_xml');
      end = close + 2;
      const instruction = xml.slice(offset + 2, close);
      if (/^xml(?:[ \t\r\n]|$)/i.test(instruction)) {
        if (offset !== 0 || !/^xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(['"])1\.0\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(['"])([^'"]+)\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(['"])(?:yes|no)\4)?[ \t\r\n]*$/.test(instruction)) fail('invalid_xml');
        const encoding = /\bencoding[ \t\r\n]*=[ \t\r\n]*(['"])([^'"]+)\1/.exec(instruction)?.[2];
        if (encoding && !/^utf-8$/i.test(encoding)) fail('unsupported_encoding', 'unsupported');
      } else if (!/^[A-Za-z_][\w.-]*(?:[ \t\r\n]|$)/.test(instruction)) fail('invalid_xml');
    } else {
      if (xml.startsWith('<!', offset)) fail('invalid_xml');
      let quote = '';
      end = offset + 1;
      for (; end < xml.length; end++) {
        if (end - offset > DOCX_LIMITS.markupBytes) fail('markup_limit', 'resource_limit');
        const character = xml[end]!;
        if (quote) {
          if (character === quote) quote = '';
          else if (character === '<') fail('invalid_xml');
        } else if (character === '"' || character === "'") quote = character;
        else if (character === '>') break;
        else if (character === '<') fail('invalid_xml');
      }
      if (end === xml.length) fail('invalid_xml');
      end++;
      const tag = xml.slice(offset + 1, end - 1);
      if (tag.startsWith('/')) {
        const close = /^\/([^ \t\r\n]+)[ \t\r\n]*$/.exec(tag);
        if (!close) fail('invalid_xml');
        const name = close[1]!;
        const frame = stack.pop();
        if (!frame || frame.name !== name || !NAME.test(name)) fail('invalid_xml');
        visitor({ type: 'close', uri: frame.uri, local: frame.local, attributes: [] });
      } else {
        const selfClosing = tag.endsWith('/');
        const body = selfClosing ? tag.slice(0, -1) : tag;
        const nameMatch = /^([^ \t\r\n]+)([\s\S]*)$/.exec(body);
        if (!nameMatch || !NAME.test(nameMatch[1]!)) fail('invalid_xml');
        const name = nameMatch[1]!;
        const rawAttributes: Array<{ name: string; value: string }> = [];
        let rest = nameMatch[2]!;
        const rawNames = new Set<string>();
        while (/[^ \t\r\n]/.test(rest)) {
          const match = /^[ \t\r\n]+([^ \t\r\n=]+)[ \t\r\n]*=[ \t\r\n]*(['"])([\s\S]*?)\2/.exec(rest);
          if (!match || !NAME.test(match[1]!) || rawNames.has(match[1]!)) fail('invalid_xml');
          rawNames.add(match[1]!);
          if (rawAttributes.length >= DOCX_LIMITS.attributes) fail('attribute_limit', 'resource_limit');
          validateCharacters(match[3]!);
          rawAttributes.push({ name: match[1]!, value: decodeEntities(match[3]!.replace(/[\t\r\n]/g, ' ')) });
          rest = rest.slice(match[0].length);
        }
        const namespaces = new Map(stack.at(-1)?.namespaces ?? initialNamespaces);
        for (const attribute of rawAttributes) {
          if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) {
            const prefix = attribute.name === 'xmlns' ? '' : attribute.name.slice(6);
            if (prefix === 'xmlns' || attribute.value === XMLNS_NAMESPACE ||
                (prefix === 'xml') !== (attribute.value === XML_NAMESPACE) ||
                (prefix && !attribute.value)) fail('invalid_xml');
            namespaces.set(prefix, attribute.value);
          }
        }
        const expanded = expandedName(name, namespaces);
        const attributes: DocxXmlAttribute[] = [];
        const expandedAttributes = new Set<string>();
        for (const attribute of rawAttributes) {
          if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) continue;
          const resolved = expandedName(attribute.name, namespaces, true);
          const key = `${resolved.uri}\u0000${resolved.local}`;
          if (expandedAttributes.has(key)) fail('invalid_xml');
          expandedAttributes.add(key);
          attributes.push({ ...resolved, value: attribute.value });
        }
        if (++work.elements > DOCX_LIMITS.elements) fail('element_limit', 'resource_limit');
        if (stack.length >= DOCX_LIMITS.depth) fail('depth_limit', 'resource_limit');
        if (!stack.length && ++roots > 1) fail('invalid_xml');
        visitor({ type: 'open', ...expanded, attributes });
        if (selfClosing) visitor({ type: 'close', ...expanded, attributes: [] });
        else stack.push({ name, ...expanded, namespaces });
      }
    }
    const token = xml.slice(offset, end);
    if (Buffer.byteLength(token) > DOCX_LIMITS.markupBytes) fail('markup_limit', 'resource_limit');
    validateCharacters(token);
    offset = end;
  }
  if (stack.length || roots !== 1) fail('invalid_xml');
  budget.check();
}

function decodeXml(bytes: Buffer): string {
  let xml: string;
  try { xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('unsupported_encoding', 'unsupported'); }
  // The XML processor's mandatory newline normalization precedes native offsets.
  return xml.replace(/\r\n?/g, '\n');
}
function attribute(token: Extract<DocxXmlToken, { type: 'open' | 'close' }>, local: string): string | undefined {
  return token.attributes.find((value) => value.local === local && !value.uri)?.value;
}

/** Structural admission completes for every part before eligible text exists. */
export async function admitBoundedDocx(buffer: Buffer, options: DocxParseOptions = {}): Promise<AdmittedDocx> {
  const budget = new DocxBudget(options.signal, options.remainingBudgetMs ?? DOCX_LIMITS.operationMs);
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 4).equals(Buffer.from('504b0304', 'hex')))
    fail('unsupported_container', 'unsupported');
  const reasons = new Set<DocxCoverageReason>();
  let nativeCoverage: DocxCoverage = 'complete';
  const omitted = (reason: DocxCoverageReason, unknown = false) => {
    reasons.add(reason);
    if (unknown) nativeCoverage = 'unknown';
    else if (nativeCoverage === 'complete') nativeCoverage = 'partial';
  };
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  const work = { elements: 0 };
  let xmlBytes = 0;
  let mainXml: string | undefined;
  let contentTypesSeen = false;
  let rootRelationshipsSeen = false;
  let mainRoutes = 0;
  const isXmlPart = (name: string) => /\.(xml|rels|vml)$/i.test(name) || name === '[Content_Types].xml' ||
    /(?:\+xml|\/xml)$/i.test(overrides.get(`/${name}`) ?? defaults.get(name.split('.').at(-1) ?? '') ?? '');
  await visitBoundedDocxZip(buffer, DOCX_LIMITS, (message) => {
    if (message.includes('operation budget')) return new DocxAdmissionError('resource_limit', 'operation_budget');
    if (message.includes('XML part byte')) return new DocxAdmissionError('resource_limit', 'xml_part_limit');
    if (/limit|expansion|directory exceeds/.test(message)) return new DocxAdmissionError('resource_limit', 'zip_limit');
    return new DocxAdmissionError('failed', 'invalid_zip');
  }, {
    signal: options.signal, deadline: budget.deadline, xmlPartBytes: DOCX_LIMITS.xmlPartBytes,
    isXmlPart,
    visit: async (name, bytes) => {
      if (!isXmlPart(name)) {
        if (/^word\/media\//.test(name)) omitted('images_or_drawings');
        else if (/^word\/embeddings\//.test(name)) omitted('embedded_content');
        else if (!name.endsWith('/')) omitted('unsupported_content', true);
        return;
      }
      if (bytes.length > DOCX_LIMITS.xmlPartBytes) fail('xml_part_limit', 'resource_limit');
      xmlBytes += bytes.length;
      if (xmlBytes > DOCX_LIMITS.xmlTotalBytes) fail('xml_total_limit', 'resource_limit');
      const xml = decodeXml(bytes);
      let depth = 0;
      let mainBodies = 0;
      const ids = new Set<string>();
      await walkXml(xml, budget, work, (token) => {
        if (token.type === 'text') return;
        if (token.type === 'close') { depth--; return; }
        depth++;
        if (depth === 1) {
          if (name === '[Content_Types].xml' && (token.uri !== CONTENT_TYPES || token.local !== 'Types')) fail('invalid_xml');
          if (name.endsWith('.rels') && (token.uri !== PACKAGE_RELATIONSHIPS || token.local !== 'Relationships')) fail('invalid_xml');
          if (name === 'word/document.xml' && (!DOCX_WORD_NAMESPACES.has(token.uri) || token.local !== 'document')) fail('unsupported_routing', 'unsupported');
        }
        if (name === 'word/document.xml' && DOCX_WORD_NAMESPACES.has(token.uri) && token.local === 'body') {
          if (depth !== 2 || ++mainBodies !== 1) fail('unsupported_routing', 'unsupported');
        }
        if (name === '[Content_Types].xml' && depth > 1) {
          if (depth !== 2 || token.uri !== CONTENT_TYPES || !['Override', 'Default'].includes(token.local)) fail('invalid_xml');
          const key = attribute(token, token.local === 'Override' ? 'PartName' : 'Extension');
          const type = attribute(token, 'ContentType');
          if (!key || !type) fail('invalid_xml');
          const map = token.local === 'Override' ? overrides : defaults;
          if (map.has(key)) fail('unsupported_routing', 'unsupported');
          map.set(key, type);
          if (/wordprocessingml.*\.main\+xml$|ms-word.*\.main\+xml$/.test(type) &&
              (key !== '/word/document.xml' || type !== MAIN_CONTENT_TYPE)) fail('unsupported_routing', 'unsupported');
        }
        if (name.endsWith('.rels') && depth > 1) {
          if (depth !== 2 || token.uri !== PACKAGE_RELATIONSHIPS || token.local !== 'Relationship') fail('invalid_xml');
          const id = attribute(token, 'Id'); const type = attribute(token, 'Type');
          const target = attribute(token, 'Target'); const mode = attribute(token, 'TargetMode');
          if (!id || !type || !target || ids.has(id) || (mode && !['Internal', 'External'].includes(mode))) fail('invalid_xml');
          ids.add(id);
          const mainRelationship = OFFICE_RELATIONSHIPS.some((uri) => type === `${uri}/officeDocument`);
          if (name === '_rels/.rels' && mainRelationship) {
            mainRoutes++;
            if (mainRoutes !== 1 || !['word/document.xml', '/word/document.xml'].includes(target) || mode === 'External') fail('unsupported_routing', 'unsupported');
          }
          if (mode === 'External') omitted('external_relationships');
          const family = type.slice(type.lastIndexOf('/') + 1);
          if (['header', 'footer', 'footnotes', 'endnotes', 'comments'].includes(family)) omitted('auxiliary_story');
          else if (['styles', 'settings', 'numbering', 'fontTable', 'theme'].includes(family)) omitted('styles');
          else if (family === 'image') omitted('images_or_drawings');
          else if (['oleObject', 'package', 'aFChunk'].includes(family)) omitted('embedded_content');
          else if (!mainRelationship && !['hyperlink', 'core-properties', 'extended-properties'].includes(family)) omitted('unsupported_content', true);
        }
      });
      if (name === 'word/document.xml' && mainBodies !== 1) fail('unsupported_routing', 'unsupported');
      if (/<\?(?!xml[ \t\r\n])/i.test(xml)) omitted('unsupported_content', true);
      if (name === '[Content_Types].xml') contentTypesSeen = true;
      else if (name === '_rels/.rels') rootRelationshipsSeen = true;
      else if (name === 'word/document.xml') mainXml = xml;
      else if (/^word\/(?:header|footer|footnotes|endnotes|comments)/.test(name)) omitted('auxiliary_story');
      else if (/^word\/(?:styles|settings|numbering|fontTable|theme\/)/.test(name)) omitted('styles');
      else if (!name.endsWith('.rels') && !/^docProps\/(?:core|app)\.xml$/.test(name)) omitted('unsupported_content', true);
    },
  });
  if (!contentTypesSeen || !rootRelationshipsSeen || mainRoutes !== 1 || !mainXml || overrides.get('/word/document.xml') !== MAIN_CONTENT_TYPE)
    fail('unsupported_routing', 'unsupported');
  const admittedMainXml = mainXml;
  budget.check();
  return {
    nativeCoverage,
    coverageReasons: [...reasons].sort(),
    walkMain: (visitor) => walkXml(admittedMainXml, budget, { elements: 0 }, visitor),
    checkBudget: () => budget.check(),
  };
}
