/**
 * Build RAG knowledge base index from Markdown documentation.
 *
 * Usage:
 *   OPENAI_API_KEY=sk-... pnpm docs:help-index
 *
 * Output:
 *   apps/api/src/help/knowledge-base.json
 *
 * The canonical source list lives in scripts/help-index-sources.json. The
 * generated file records a fingerprint of that list, every source and the
 * index implementation so releases can prove that the index is current.
 */

import fs from 'node:fs';
import path from 'node:path';
import OpenAI from 'openai';
import {
  computeHelpSourceFingerprint,
  loadHelpIndexSources,
} from './help-index-contract.mjs';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const OUTPUT_FILE = 'apps/api/src/help/knowledge-base.json';
const EMBEDDING_MODEL = 'text-embedding-3-small'; // 1536 dims, cheap, fast
const MAX_CHUNK_CHARS = 1800; // ~450 tokens, safe for embedding context

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface HelpChunk {
  id: string;
  sourceFile: string;
  lang: string;
  title: string;       // H2 heading
  subtitle: string;    // H3 heading (empty if none)
  content: string;     // full text of the chunk
  embedding: number[];
}

export interface KnowledgeBase {
  buildAt: string;
  model: string;
  sourceFingerprint: string;
  chunks: HelpChunk[];
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function parseChunks(markdown: string, sourceFile: string, lang: string): Omit<HelpChunk, 'id' | 'embedding'>[] {
  const lines = markdown.split('\n');
  const chunks: Omit<HelpChunk, 'id' | 'embedding'>[] = [];

  let currentH2 = '';
  let currentH3 = '';
  let buffer: string[] = [];

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (content.length < 80) return; // skip tiny fragments

    // Split oversized chunks by paragraph
    if (content.length > MAX_CHUNK_CHARS) {
      const paragraphs = content.split(/\n{2,}/);
      let part: string[] = [];
      for (const para of paragraphs) {
        if ((part.join('\n\n') + '\n\n' + para).length > MAX_CHUNK_CHARS && part.length > 0) {
          chunks.push({ sourceFile, lang, title: currentH2, subtitle: currentH3, content: part.join('\n\n').trim() });
          part = [para];
        } else {
          part.push(para);
        }
      }
      if (part.length > 0) {
        chunks.push({ sourceFile, lang, title: currentH2, subtitle: currentH3, content: part.join('\n\n').trim() });
      }
    } else {
      chunks.push({ sourceFile, lang, title: currentH2, subtitle: currentH3, content });
    }
    buffer = [];
  };

  for (const line of lines) {
    // Skip sync comments and empty metadata lines
    if (line.startsWith('<!--') || line.startsWith('> ')) continue;

    if (line.startsWith('## ')) {
      flush();
      currentH2 = line.replace(/^##\s+/, '').trim();
      currentH3 = '';
      buffer = [`## ${currentH2}`];
    } else if (line.startsWith('### ')) {
      // Don't flush on H3 — keep under parent H2 chunk, just update subtitle
      currentH3 = line.replace(/^###\s+/, '').trim();
      buffer.push(line);
    } else {
      buffer.push(line);
    }
  }
  flush();

  return chunks;
}

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

async function embed(client: OpenAI, texts: string[]): Promise<number[][]> {
  // Batch in groups of 100 (OpenAI limit)
  const results: number[][] = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100);
    const resp = await client.embeddings.create({ model: EMBEDDING_MODEL, input: batch });
    results.push(...resp.data.map((d) => d.embedding));
    if (i + 100 < texts.length) {
      await new Promise((r) => setTimeout(r, 200)); // rate limit safety
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error('OPENAI_API_KEY is not set');
    process.exit(1);
  }

  const client = new OpenAI({ apiKey });
  const root = path.resolve(__dirname, '..');
  const sourceFiles = loadHelpIndexSources(root);
  const sourceFingerprint = computeHelpSourceFingerprint(root);

  const rawChunks: Omit<HelpChunk, 'id' | 'embedding'>[] = [];

  for (const { file, lang } of sourceFiles) {
    const filePath = path.join(root, file);
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = parseChunks(content, file, lang);
    rawChunks.push(...parsed);
    console.log(`  ${file}: ${parsed.length} chunks`);
  }

  console.log(`\nTotal chunks: ${rawChunks.length}`);
  console.log('Generating embeddings...');

  const texts = rawChunks.map((c) => `${c.title}\n${c.subtitle ? c.subtitle + '\n' : ''}${c.content}`);
  const embeddings = await embed(client, texts);

  const chunks: HelpChunk[] = rawChunks.map((c, i) => ({
    id: `chunk-${i}`,
    ...c,
    embedding: embeddings[i]!,
  }));

  if (computeHelpSourceFingerprint(root) !== sourceFingerprint) {
    throw new Error('Help-index sources changed while embeddings were generated');
  }

  const kb: KnowledgeBase = {
    buildAt: new Date().toISOString(),
    model: EMBEDDING_MODEL,
    sourceFingerprint,
    chunks,
  };

  const outPath = path.join(root, OUTPUT_FILE);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(kb, null, 2));

  const sizeMb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(2);
  console.log(`\nWrote ${chunks.length} chunks to ${OUTPUT_FILE} (${sizeMb} MB)`);
  console.log('Done.');
}

main().catch((err) => { console.error(err); process.exit(1); });
