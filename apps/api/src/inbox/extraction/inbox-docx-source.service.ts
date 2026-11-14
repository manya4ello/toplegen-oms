import { Injectable } from '@nestjs/common';
import {
  admitBoundedDocx,
  DOCX_LIMITS,
  DOCX_MIME_TYPE,
  DOCX_WORD_NAMESPACES,
  DocxAdmissionError,
  type DocxCoverage,
  type DocxCoverageReason,
  type DocxParseOptions,
  type DocxRefusalReason,
  type DocxXmlToken,
} from '../../common/bounded-docx-admission';
import type { NativeTextSegment } from '../../procurement/supplier-document-extraction.service';

export type InboxDocxNativeResult =
  | {
      status: 'succeeded';
      method: 'inbox-docx-native-v1';
      version: '1';
      text: string;
      segments: NativeTextSegment[];
      nativeCoverage: DocxCoverage;
      coverageReasons: DocxCoverageReason[];
    }
  | {
      status: 'needs_manual';
      method: 'inbox-docx-native-v1';
      version: '1';
      failureCode: 'DOCX_RESOURCE_LIMIT' | 'DOCX_UNSUPPORTED' | 'DOCX_INVALID';
      failureDetail: DocxRefusalReason;
    };

interface Fragment { text: string; kind: 'literal' | 'scaffold' }
interface Run { fragments: Fragment[]; hidden: boolean; units: number }
interface Frame { uri: string; local: string; omit: boolean; properties: boolean; run?: Run; contentStarted?: boolean }
const CONTAINERS = new Set(['document', 'body', 'p', 'r', 't', 'tbl', 'tr', 'tc', 'hyperlink']);
const PROPERTIES = new Set(['pPr', 'rPr', 'tblPr', 'tblGrid', 'trPr', 'tcPr', 'sectPr']);
const INERT = new Set(['bookmarkStart', 'bookmarkEnd', 'proofErr', 'permStart', 'permEnd', 'lastRenderedPageBreak']);
const PROPERTY_PARENTS: Readonly<Record<string, readonly string[]>> = {
  pPr: ['p'], rPr: ['r', 'pPr'], tblPr: ['tbl'], tblGrid: ['tbl'],
  trPr: ['tr'], tcPr: ['tc'], sectPr: ['body', 'pPr'],
};
// A small understood inert subset, not an XSD validator. Unsupported shapes or
// scalar content remain non-emitting and explicitly unknown.
const PROPERTY_CHILDREN: Readonly<Record<string, readonly string[]>> = {
  rPr: ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'u', 'strike', 'dstrike', 'caps', 'smallCaps', 'color', 'sz', 'szCs', 'lang', 'noProof', 'rtl', 'vanish', 'webHidden'],
  pPr: ['pStyle', 'spacing', 'ind', 'jc', 'keepNext', 'keepLines', 'widowControl', 'pageBreakBefore', 'rPr', 'sectPr'],
  tblPr: ['tblStyle', 'tblW', 'tblLayout', 'tblLook'],
  tblGrid: ['gridCol'],
  trPr: ['cantSplit', 'tblHeader', 'trHeight', 'gridBefore', 'gridAfter', 'wBefore', 'wAfter'],
  tcPr: ['tcW', 'gridSpan', 'vMerge', 'hMerge', 'vAlign', 'noWrap', 'tcFitText', 'textDirection'],
  sectPr: ['headerReference', 'footerReference', 'pgSz', 'pgMar', 'cols', 'docGrid', 'type', 'titlePg'],
  cols: ['col'],
};

@Injectable()
export class InboxDocxSourceService {
  /** Pure bytes-to-native-text mechanism; no storage, model, network or file IO. */
  async extractNative(
    fileName: string,
    mimeType: string,
    buffer: Buffer,
    options: DocxParseOptions = {},
  ): Promise<InboxDocxNativeResult> {
    const method = 'inbox-docx-native-v1' as const;
    const version = '1' as const;
    try {
      if (!/\.docx$/i.test(fileName) || mimeType !== DOCX_MIME_TYPE)
        throw new DocxAdmissionError('unsupported', 'invalid_envelope');
      const admitted = await admitBoundedDocx(buffer, options);
      let coverage = admitted.nativeCoverage;
      const reasons = new Set(admitted.coverageReasons);
      const omitted = (reason: DocxCoverageReason, unknown = false) => {
        reasons.add(reason);
        if (unknown) coverage = 'unknown';
        else if (coverage === 'complete') coverage = 'partial';
      };
      const chunks: string[] = [];
      const segments: NativeTextSegment[] = [];
      let units = 0;
      let fieldDepth = 0;
      const stack: Frame[] = [];
      let currentRun: Run | undefined;
      const assertTextBudget = (size: number) => {
        admitted.checkBudget();
        if (size > DOCX_LIMITS.textUnits)
          throw new DocxAdmissionError('resource_limit', 'text_limit');
      };
      const append = (text: string, kind: 'literal' | 'scaffold') => {
        if (!text) return;
        assertTextBudget(units + text.length);
        const end = units + text.length;
        chunks.push(text);
        const previous = segments.at(-1);
        if (previous?.kind === kind && previous.end === units) previous.end = end;
        else segments.push({ start: units, end, kind });
        units = end;
      };
      const runText = (text: string, kind: 'literal' | 'scaffold') => {
        if (!currentRun || currentRun.hidden || !text) return;
        assertTextBudget(units + currentRun.units + text.length);
        currentRun.fragments.push({ text, kind });
        currentRun.units += text.length;
      };
      const wordAttribute = (token: Exclude<DocxXmlToken, { type: 'text' }>, name: string) =>
        token.attributes.find((attribute) => DOCX_WORD_NAMESPACES.has(attribute.uri) && attribute.local === name)?.value;
      await admitted.walkMain((token) => {
        admitted.checkBudget();
        if (token.type === 'text') {
          const frame = stack.at(-1);
          if (frame && !frame.omit && !frame.properties && frame.local === 't' &&
              DOCX_WORD_NAMESPACES.has(frame.uri) && stack.at(-2)?.local === 'r') {
            if (!fieldDepth) runText(token.text, 'literal');
          } else if (/[^ \t\r\n]/.test(token.text) && frame && !frame.omit) {
            // Unsupported scalar text never silently becomes an empty complete source.
            omitted('unsupported_content', true);
          }
          return;
        }
        if (token.type === 'close') {
          const frame = stack.pop()!;
          if (frame.run) {
            if (!frame.run.hidden) for (const fragment of frame.run.fragments) append(fragment.text, fragment.kind);
            frame.run.fragments.length = 0;
            currentRun = undefined;
          }
          if (!frame.omit && !frame.properties && DOCX_WORD_NAMESPACES.has(frame.uri) && ['p', 'tc', 'tr'].includes(frame.local))
            append('\n', 'scaffold');
          return;
        }
        const parent = stack.at(-1);
        const word = DOCX_WORD_NAMESPACES.has(token.uri);
        const frame: Frame = {
          uri: token.uri, local: token.local,
          omit: parent?.omit ?? false,
          properties: (parent?.properties ?? false) || (word && PROPERTIES.has(token.local)),
        };
        if (!frame.omit && parent && !parent.properties && DOCX_WORD_NAMESPACES.has(parent.uri) && ['tr', 'tc'].includes(parent.local)) {
          const ownProperties = word && token.local === `${parent.local}Pr`;
          // Refusing a late property block discards the whole result, including
          // any earlier fragments; no row/cell graph or rollback buffer is needed.
          if (ownProperties && parent.contentStarted)
            throw new DocxAdmissionError('failed', 'invalid_xml');
          if (!ownProperties) parent.contentStarted = true;
        }
        if (!frame.omit && frame.properties && !word) {
          omitted('unsupported_content', true);
        } else if (!frame.omit && word && frame.properties) {
          const owner = stack.at(-2);
          const tableDeletion = owner && DOCX_WORD_NAMESPACES.has(owner.uri) && parent && DOCX_WORD_NAMESPACES.has(parent.uri) && (
            (token.local === 'del' && parent.local === 'trPr' && owner.local === 'tr') ||
            (token.local === 'cellDel' && parent.local === 'tcPr' && owner.local === 'tc')
          );
          if (tableDeletion && owner && parent) {
            owner.omit = true;
            parent.omit = true;
            frame.omit = true;
            omitted('deleted_text');
          } else {
            const understood = parent && DOCX_WORD_NAMESPACES.has(parent.uri) && (
              PROPERTIES.has(token.local)
                ? PROPERTY_PARENTS[token.local]?.includes(parent.local)
                : PROPERTY_CHILDREN[parent.local]?.includes(token.local)
            );
            if (!understood) omitted('unsupported_content', true);
          }
          if (['rStyle', 'pStyle', 'tblStyle'].includes(token.local)) omitted('styles');
          if (['headerReference', 'footerReference'].includes(token.local)) omitted('auxiliary_story');
          if (['vanish', 'webHidden'].includes(token.local) && parent?.local === 'rPr' && stack.at(-2)?.run === currentRun && currentRun) {
            const value = wordAttribute(token, 'val');
            if (value === undefined || ['true', '1', 'on'].includes(value)) {
              currentRun.hidden = true;
              currentRun.fragments.length = 0;
              currentRun.units = 0;
              omitted('hidden_text');
            } else if (!['false', '0', 'off'].includes(value)) {
              currentRun.hidden = true;
              currentRun.fragments.length = 0;
              currentRun.units = 0;
              omitted('hidden_text', true);
            }
          }
        } else if (!frame.omit) {
          if (!word) {
            frame.omit = true;
            const drawing = /drawingml|schemas-microsoft-com:vml|markup-compatibility/.test(token.uri);
            omitted(drawing ? 'images_or_drawings' : 'unsupported_content', !drawing);
          } else if (['fldSimple', 'instrText'].includes(token.local)) {
            frame.omit = true;
            omitted('fields');
          } else if (['del', 'delText', 'moveFrom'].includes(token.local)) {
            frame.omit = true;
            omitted('deleted_text');
          } else if (['drawing', 'pict', 'txbxContent'].includes(token.local)) {
            frame.omit = true;
            omitted('images_or_drawings');
          } else if (['object', 'altChunk', 'subDoc'].includes(token.local)) {
            frame.omit = true;
            omitted('embedded_content');
          } else if (['footnoteReference', 'endnoteReference', 'commentReference', 'commentRangeStart', 'commentRangeEnd'].includes(token.local)) {
            frame.omit = true;
            omitted('auxiliary_story');
          } else if (token.local === 'fldChar') {
            omitted('fields');
            const type = wordAttribute(token, 'fldCharType');
            if (type === 'begin') fieldDepth++;
            else if (type === 'end' && fieldDepth) fieldDepth--;
            else if (type !== 'separate' || !fieldDepth)
              throw new DocxAdmissionError('failed', 'invalid_xml');
          } else if (['tab', 'br', 'cr'].includes(token.local)) {
            if (!fieldDepth) runText(token.local === 'tab' ? '\t' : '\n', 'scaffold');
          } else if (!CONTAINERS.has(token.local) && !INERT.has(token.local)) {
            frame.omit = true;
            omitted('unsupported_content', true);
          } else if (token.local === 'r') {
            if (currentRun || !parent || !['p', 'hyperlink'].includes(parent.local)) {
              frame.omit = true;
              omitted('unsupported_content', true);
            } else {
              currentRun = { fragments: [], hidden: false, units: 0 };
              frame.run = currentRun;
            }
          } else if (CONTAINERS.has(token.local) && token.local !== 'document') {
            const parents: Record<string, readonly string[]> = {
              body: ['document'], p: ['body', 'tc'], t: ['r'], tbl: ['body', 'tc'],
              tr: ['tbl'], tc: ['tr'], hyperlink: ['p'],
            };
            if (!parent || !parents[token.local]?.includes(parent.local)) {
              frame.omit = true;
              omitted('unsupported_content', true);
            }
          }
        }
        stack.push(frame);
      });
      if (fieldDepth) omitted('fields', true);
      admitted.checkBudget();
      // Both fragments and their final join were bounded before each append.
      const text = chunks.join('');
      admitted.checkBudget();
      return { status: 'succeeded', method, version, text, segments, nativeCoverage: coverage, coverageReasons: [...reasons].sort() };
    } catch (error) {
      if (!(error instanceof DocxAdmissionError)) throw error;
      return {
        status: 'needs_manual', method, version,
        failureCode: error.outcome === 'resource_limit' ? 'DOCX_RESOURCE_LIMIT' : error.outcome === 'unsupported' ? 'DOCX_UNSUPPORTED' : 'DOCX_INVALID',
        failureDetail: error.reason,
      };
    }
  }
}
