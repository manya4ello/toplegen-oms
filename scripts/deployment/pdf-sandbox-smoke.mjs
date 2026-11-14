#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { deflateSync } from 'node:zlib';

const workerUrl = process.env.SUPPLIER_PDF_WORKER_URL;
const token = process.env.SUPPLIER_PDF_WORKER_TOKEN;

function textPdf() {
  const stream =
    'BT /F1 12 Tf 72 720 Td (Supplier SKU-123 quantity 10 price USD 5 lead 7 days) Tj ET';
  const objects = [
    '',
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body);
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'binary');
}

function hostileCompressedTextPdf(textCharacters = 2_100_000) {
  const operators = [];
  let remaining = textCharacters;
  while (remaining > 0) {
    const count = Math.min(10_000, remaining);
    operators.push(`(${'A'.repeat(count)}) Tj 0 -1 Td`);
    remaining -= count;
  }
  const content = deflateSync(
    Buffer.from(
      `BT /F1 0.001 Tf 72 720 Td ${operators.join(' ')} ET`,
      'binary',
    ),
    { level: 9 },
  );
  const objects = [
    Buffer.alloc(0),
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'binary'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'binary'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      'binary',
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`,
        'binary',
      ),
      content,
      Buffer.from('\nendstream', 'binary'),
    ]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  const chunks = [Buffer.from('%PDF-1.4\n', 'binary')];
  const offsets = [0];
  let byteLength = chunks[0].length;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = byteLength;
    const object = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, 'binary'),
      objects[id],
      Buffer.from('\nendobj\n', 'binary'),
    ]);
    chunks.push(object);
    byteLength += object.length;
  }
  const xrefOffset = byteLength;
  chunks.push(
    Buffer.from(
      [
        `xref\n0 ${objects.length}\n`,
        '0000000000 65535 f \n',
        ...offsets
          .slice(1)
          .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`),
        `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
      ].join(''),
      'binary',
    ),
  );
  return Buffer.concat(chunks);
}

async function request(path, init = {}) {
  const response = await fetch(new URL(path, workerUrl), {
    ...init,
    signal: AbortSignal.timeout(20_000),
  });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`PDF worker returned non-JSON HTTP ${response.status}`);
  }
  return { response, body };
}

async function parse(mode, bytes, bearer = token) {
  return request(`/v1/pdf/parse?mode=${mode}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/pdf',
    },
    body: bytes,
  });
}

async function expiredUploadBudget(bytes) {
  const url = new URL('/v1/pdf/parse?mode=text', workerUrl);
  const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let uploadTimer;
    const request = transport(url, {
      method: 'POST',
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/pdf',
        'Content-Length': bytes.length,
        'X-Pdf-Budget-Ms': '5',
      },
    }, (response) => {
      const chunks = [];
      let length = 0;
      response.on('data', (chunk) => {
        length += chunk.length;
        if (length > 64 * 1024) {
          request.destroy(new Error('Budget refusal response exceeded its limit'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(uploadTimer);
        try {
          resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch (error) {
          reject(error);
        }
      });
      response.on('error', reject);
    });
    request.on('error', (error) => {
      clearTimeout(uploadTimer);
      // An upload cancelled by the worker may close its HTTP connection before
      // a refusal body can be written. A transport timeout is never a pass.
      if (error.code === 'ECONNRESET' || error.code === 'EPIPE') resolve({ closed: true });
      else reject(error);
    });
    request.write(bytes.subarray(0, 16));
    uploadTimer = setTimeout(() => request.end(bytes.subarray(16)), 60);
  });
}

async function main() {
  assert.ok(workerUrl, 'SUPPLIER_PDF_WORKER_URL is required');
  assert.ok(token?.length >= 32, 'SUPPLIER_PDF_WORKER_TOKEN must be strong');

  const health = await request('/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.body.status, 'ok');
  assert.equal(health.body.hardening?.ok, true);
  assert.equal(health.body.hardening?.swapMaxBytes, 0);
  assert.ok(health.body.hardening?.memoryMaxBytes <= 512 * 1024 * 1024);
  assert.ok(health.body.hardening?.pidsMax <= 32);
  assert.equal(health.body.hardening?.noNewPrivileges, true);
  assert.equal(health.body.hardening?.capabilitiesDropped, true);
  assert.equal(health.body.hardening?.nonRoot, true);
  assert.equal(health.body.hardening?.readOnlyRoot, true);

  const valid = await parse('text', textPdf());
  assert.equal(valid.response.status, 200, `Native PDF parse failed: ${valid.body.code ?? 'unknown'}`);
  assert.equal(valid.body.ok, true);
  assert.equal(valid.body.total, 1);
  assert.match(valid.body.text, /Supplier SKU-123/);
  assert.ok(Array.isArray(valid.body.segments) && valid.body.segments.length > 0, 'Native PDF must retain real page segments');
  for (const segment of valid.body.segments) {
    assert.equal(segment.kind, 'literal');
    assert.ok(Number.isInteger(segment.start) && segment.start >= 0);
    assert.ok(Number.isInteger(segment.end) && segment.end > segment.start && segment.end <= valid.body.text.length);
    assert.equal(segment.page, 1);
  }
  assert.ok(valid.body.segments.some((segment) => /Supplier SKU-123/.test(valid.body.text.slice(segment.start, segment.end))));

  const expired = await expiredUploadBudget(textPdf());
  if (!expired.closed) {
    assert.equal(expired.status, 422);
    assert.equal(expired.body.ok, false);
    assert.equal(expired.body.code, 'PDF_RESOURCE_LIMIT_EXCEEDED');
  }
  const recovered = await parse('text', textPdf());
  assert.equal(recovered.response.status, 200, 'Budget refusal must release worker capacity');
  assert.equal(recovered.body.ok, true);

  const hostile = await parse('text', hostileCompressedTextPdf());
  assert.equal(hostile.response.status, 422);
  assert.equal(hostile.body.ok, false);
  assert.equal(hostile.body.code, 'PDF_RESOURCE_LIMIT_EXCEEDED');

  const unauthorized = await parse('info', textPdf(), `${token}-wrong`);
  assert.equal(unauthorized.response.status, 401);
  assert.equal(unauthorized.body.code, 'UNAUTHORIZED');

  // Genuine POI Word 97 fixture already used by upload compatibility tests.
  // Exact source bytes are copied into the image; this is a native HTTP proof.
  const wordBytes = readFileSync(new URL('./fixtures/legacy.doc', import.meta.url));
  assert.equal(createHash('sha256').update(wordBytes).digest('hex'),
    '4876e828e62d490fa188c7c4e47013e2e0dfdf02f5903dfd374bc0d2b2049ca1');
  const word = await request('/v1/word/parse', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/msword', 'X-Word-Budget-Ms': '20000' },
    body: wordBytes,
  });
  assert.equal(word.response.status, 200, `Native Word parse failed: ${word.body.code ?? 'unknown'}`);
  assert.equal(word.body.ok, true);
  assert.equal(word.body.coverage, 'unknown');
  assert.equal(word.body.text, 'This is a simple file created with Word 97-SR2.\n');
  assert.deepEqual(word.body.segments, [
    { start: 0, end: 47, kind: 'literal' }, { start: 47, end: 48, kind: 'scaffold' },
  ]);

  console.log(
    '[pdf-sandbox-smoke] Hardened shared worker, native PDF/Word segments, upload deadline/capacity recovery, resource limit and authentication passed.',
  );
}

const smokeDeadline = setTimeout(() => {
  console.error('[pdf-sandbox-smoke] FAILED: proof did not finish within 90 seconds');
  process.exit(1);
}, 90_000);

main().then(() => clearTimeout(smokeDeadline)).catch((error) => {
  clearTimeout(smokeDeadline);
  console.error(
    `[pdf-sandbox-smoke] FAILED: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
