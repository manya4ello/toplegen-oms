import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { SaxesParser } from 'saxes';
import type {
  NativeTextSegment,
  SupplierNativeParseOptions,
} from '../procurement/supplier-document-extraction.service';

export const LEGACY_WORD_MAX_INPUT_BYTES = 25 * 1024 * 1024;
export const LEGACY_WORD_MAX_TEXT_UNITS = 2_000_000;
export const LEGACY_WORD_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
export const LEGACY_WORD_MAX_SEGMENTS = 100_000;
export const LEGACY_WORD_FAILURE_CODES = [
  'WORD_INVALID',
  'WORD_UNSUPPORTED',
  'WORD_INVALID_OUTPUT',
  'WORD_RESOURCE_LIMIT_EXCEEDED',
  'WORD_SANDBOX_UNAVAILABLE',
] as const;
export type LegacyWordFailureCode = (typeof LEGACY_WORD_FAILURE_CODES)[number];
const messages: Record<LegacyWordFailureCode, string> = {
  WORD_INVALID: 'Legacy Word input is empty or invalid',
  WORD_UNSUPPORTED: 'Legacy Word document is corrupt, encrypted or unsupported',
  WORD_INVALID_OUTPUT: 'Legacy Word converter returned unsupported output',
  WORD_RESOURCE_LIMIT_EXCEEDED:
    'Legacy Word resource budget exceeded or cancelled',
  WORD_SANDBOX_UNAVAILABLE: 'Isolated legacy Word worker is unavailable',
};
export class LegacyWordError extends Error {
  constructor(readonly code: LegacyWordFailureCode) {
    super(messages[code]);
  }
}
export interface LegacyWordText {
  text: string;
  segments: NativeTextSegment[];
  coverage: 'unknown';
}
type Piece = { text: string; kind: 'literal' | 'scaffold' };
type Frame = {
  name: string;
  depth: number;
  body: boolean;
  ignored: boolean;
  leaf: boolean;
  inline: boolean;
  blockChild: boolean;
  pieces: Piece[];
};
const inlineTags = new Set([
  'emphasis',
  'superscript',
  'subscript',
  'filename',
]);
const leafTags = new Set(['para', 'entry', 'title', 'subtitle']);
const blockTags = new Set([
  'chapter',
  'sect1',
  'sect2',
  'sect3',
  'sect4',
  'sect5',
  'section',
  'informaltable',
  'tgroup',
  'colspec',
  'tbody',
  'row',
  'itemizedlist',
  'orderedlist',
  'listitem',
  'footnote',
]);
const fixedDoctype =
  'book PUBLIC "-//OASIS//DTD DocBook XML V4.1.2//EN" "http://www.oasis-open.org/docbook/xml/4.1.2/docbookx.dtd"';

/** Project the pinned converter's DocBook body; never load its external DTD. */
export function projectLegacyWordXml(xml: string): LegacyWordText {
  if (xml.length > LEGACY_WORD_MAX_TEXT_UNITS)
    throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
  const stack: Frame[] = [];
  let doctypeSeen = false,
    rootSeen = false,
    chapterSeen = false,
    events = 0;
  const result: Piece[] = [];
  const tick = () => {
    if (++events > 200_000)
      throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
  };
  const append = (pieces: Piece[], text: string, kind: Piece['kind']) => {
    if (!text) return;
    const last = pieces[pieces.length - 1];
    if (last?.kind === kind) last.text += text;
    else pieces.push({ text, kind });
    if (pieces.length > LEGACY_WORD_MAX_SEGMENTS)
      throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
  };
  const parser = new SaxesParser({ xmlns: false });
  parser.on('error', () => {
    throw new LegacyWordError('WORD_INVALID_OUTPUT');
  });
  parser.on('doctype', (value) => {
    tick();
    if (doctypeSeen || value.trim().replace(/\s+/g, ' ') !== fixedDoctype)
      throw new LegacyWordError('WORD_INVALID_OUTPUT');
    doctypeSeen = true;
  });
  parser.on('processinginstruction', () => {
    throw new LegacyWordError('WORD_INVALID_OUTPUT');
  });
  parser.on('cdata', () => {
    throw new LegacyWordError('WORD_INVALID_OUTPUT');
  });
  parser.on('opentag', (tag) => {
    tick();
    const parent = stack[stack.length - 1];
    if (stack.length >= 64)
      throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
    if (!parent) {
      if (rootSeen || tag.name !== 'book')
        throw new LegacyWordError('WORD_INVALID_OUTPUT');
      rootSeen = true;
    }
    const isChapter =
      tag.name === 'chapter' && parent?.name === 'book' && !parent.ignored;
    if (isChapter) chapterSeen = true;
    const body = isChapter || !!parent?.body;
    const known =
      leafTags.has(tag.name) ||
      inlineTags.has(tag.name) ||
      blockTags.has(tag.name);
    const ignored = !!parent?.ignored || (body ? !known : tag.name !== 'book');
    if (body && !parent?.ignored && parent && tag.name === 'beginpage') {
      // xml.c's combined page tag is preceded by LF plus the current XML
      // stack depth in spaces. Preserve that exact wrapper as scaffold,
      // including when the same SAX text piece also contains lexical text.
      const last = parent.pieces[parent.pieces.length - 1];
      const wrapper = '\n' + ' '.repeat(stack.length);
      if (last?.kind === 'literal' && last.text.endsWith(wrapper)) {
        last.text = last.text.slice(0, -wrapper.length);
        append(parent.pieces, wrapper, 'scaffold');
      }
    }
    if (body && !parent?.ignored && ignored && parent)
      append(parent.pieces, '\n', 'scaffold');
    if (parent && body && !ignored && !inlineTags.has(tag.name)) {
      parent.blockChild = true;
      if (parent.leaf) append(parent.pieces, '\n', 'scaffold');
    }
    stack.push({
      name: tag.name,
      depth: stack.length,
      body,
      ignored,
      leaf: leafTags.has(tag.name),
      inline: inlineTags.has(tag.name),
      blockChild: false,
      pieces: [],
    });
  });
  parser.on('text', (text) => {
    tick();
    const frame = stack[stack.length - 1];
    if (!frame?.body || frame.ignored) return;
    if (frame.leaf || frame.inline) append(frame.pieces, text, 'literal');
    else if (/\S/u.test(text)) append(frame.pieces, '\n', 'scaffold');
  });
  parser.on('closetag', () => {
    tick();
    const frame = stack.pop()!;
    if (!frame.body || frame.ignored) return;
    const pieces = frame.pieces;
    if (frame.leaf && ['para', 'entry'].includes(frame.name)) {
      // xml.c emits exactly one opening LF and a closing LF plus stack-depth
      // spaces. Remove those once from the entire leaf, never from SAX chunks.
      const first = pieces[0],
        last = pieces[pieces.length - 1];
      if (first?.kind === 'literal' && first.text.startsWith('\n'))
        first.text = first.text.slice(1);
      const suffix = '\n' + ' '.repeat(frame.depth);
      if (last?.kind === 'literal' && last.text.endsWith(suffix))
        last.text = last.text.slice(0, -suffix.length);
      if (frame.blockChild)
        for (const piece of pieces)
          if (piece.kind === 'literal' && !/\S/u.test(piece.text))
            piece.kind = 'scaffold';
    }
    const parent = stack[stack.length - 1];
    const destination =
      parent?.body && !parent.ignored ? parent.pieces : result;
    for (const piece of pieces) append(destination, piece.text, piece.kind);
    if (frame.leaf && pieces.some((piece) => piece.text.length > 0))
      append(destination, '\n', 'scaffold');
  });
  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof LegacyWordError) throw error;
    throw new LegacyWordError('WORD_INVALID_OUTPUT');
  }
  if (!doctypeSeen || !rootSeen || !chapterSeen || stack.length)
    throw new LegacyWordError('WORD_INVALID_OUTPUT');
  const segments: NativeTextSegment[] = [];
  const chunks: string[] = [];
  let length = 0;
  const emit = (text: string, kind: Piece['kind']) => {
    if (!text) return;
    const start = length;
    length += text.length;
    if (
      length > LEGACY_WORD_MAX_TEXT_UNITS ||
      segments.length >= LEGACY_WORD_MAX_SEGMENTS
    )
      throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
    chunks.push(text);
    const last = segments[segments.length - 1];
    if (last?.kind === kind) last.end = length;
    else segments.push({ start, end: length, kind });
  };
  for (const piece of result) {
    if (piece.kind === 'scaffold') {
      emit(piece.text, 'scaffold');
      continue;
    }
    let offset = 0;
    // Retained semantic LF/TAB and fixed source-derived placeholders cannot
    // authorize a quote, including a literal collision with a placeholder.
    for (const match of piece.text.matchAll(
      /\[(?:pic|\?|[ivxlcdm]*)\]|[\n\t]/g,
    )) {
      emit(piece.text.slice(offset, match.index), 'literal');
      emit(match[0], 'scaffold');
      offset = match.index! + match[0].length;
    }
    emit(piece.text.slice(offset), 'literal');
  }
  return { text: chunks.join(''), segments, coverage: 'unknown' };
}

/** Only the isolated worker calls this; bytes never become a path or command. */
export async function parseLegacyWord(
  bytes: Buffer,
  options: SupplierNativeParseOptions = {},
): Promise<LegacyWordText> {
  if (!bytes.length) throw new LegacyWordError('WORD_INVALID');
  if (
    bytes.length > LEGACY_WORD_MAX_INPUT_BYTES ||
    options.signal?.aborted ||
    (options.remainingBudgetMs !== undefined &&
      (!Number.isFinite(options.remainingBudgetMs) ||
        options.remainingBudgetMs <= 0))
  )
    throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
  const timeoutMs = Math.min(15_000, options.remainingBudgetMs ?? 15_000);
  const deadline = performance.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('/usr/local/bin/antiword', ['-w', '0', '-x', 'db', '-'], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: '/usr/local/bin:/usr/bin:/bin',
          ANTIWORDHOME: '/usr/share/antiword',
          LANG: 'C.UTF-8',
          LC_ALL: 'C.UTF-8',
        },
      });
    } catch {
      reject(new LegacyWordError('WORD_SANDBOX_UNAVAILABLE'));
      return;
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const chunks: string[] = [];
    let stdoutBytes = 0,
      units = 0,
      stderrBytes = 0;
    let failure: LegacyWordFailureCode | undefined;
    const stop = (code: LegacyWordFailureCode) => {
      failure ??= code;
      child.kill('SIGKILL');
    };
    const abort = () => stop('WORD_RESOURCE_LIMIT_EXCEEDED');
    const timer = setTimeout(abort, timeoutMs);
    timer.unref();
    options.signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => {
      failure ??= 'WORD_SANDBOX_UNAVAILABLE';
    });
    child.stdin!.on('error', () => stop('WORD_UNSUPPORTED'));
    child.stdout!.on('data', (chunk: Buffer) => {
      if (failure) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > 6_000_000) {
        stop('WORD_RESOURCE_LIMIT_EXCEEDED');
        return;
      }
      try {
        const text = decoder.decode(chunk, { stream: true });
        units += text.length;
        if (units > LEGACY_WORD_MAX_TEXT_UNITS) {
          stop('WORD_RESOURCE_LIMIT_EXCEEDED');
          return;
        }
        chunks.push(text);
      } catch {
        stop('WORD_INVALID_OUTPUT');
      }
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > 64 * 1024) stop('WORD_RESOURCE_LIMIT_EXCEEDED');
    });
    child.stdout!.on('error', () => stop('WORD_UNSUPPORTED'));
    child.stderr!.on('error', () => stop('WORD_UNSUPPORTED'));
    child.once(
      'close',
      (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        // close, rather than exit/error, is the queue-release/reaping boundary.
        if (failure) {
          reject(new LegacyWordError(failure));
          return;
        }
        if (options.signal?.aborted || performance.now() >= deadline) {
          reject(new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED'));
          return;
        }
        if (code !== 0 || signal) {
          reject(new LegacyWordError('WORD_UNSUPPORTED'));
          return;
        }
        try {
          const tail = decoder.decode();
          if (units + tail.length > LEGACY_WORD_MAX_TEXT_UNITS)
            throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
          chunks.push(tail);
          const projected = projectLegacyWordXml(chunks.join(''));
          if (options.signal?.aborted || performance.now() >= deadline)
            throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
          resolve(projected);
        } catch (error) {
          reject(
            error instanceof LegacyWordError
              ? error
              : new LegacyWordError('WORD_INVALID_OUTPUT'),
          );
        }
      },
    );
    if (options.signal?.aborted) abort();
    else child.stdin!.end(bytes);
  });
}
