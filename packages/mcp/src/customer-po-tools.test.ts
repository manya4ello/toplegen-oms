import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/server';
import { ToplegenClient } from './client.js';
import { registerToplegenTools } from './tools.js';
import type { ToplegenMcpConfig } from './config.js';

it('sends the original bytes, replay key and JSON fields through actual multipart HTTP and keeps buyer tools out of the portal', async () => {
  const calls: { path: string; key: string | null; fields: FormData }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = new Response(Buffer.concat(chunks), {
      headers: { 'content-type': req.headers['content-type']! },
    });
    calls.push({
      path: req.url!,
      key: String(req.headers['idempotency-key']),
      fields: await request.formData(),
    });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'proof' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const client = new ToplegenClient({
      baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
      token: 'fixture',
    } as ToplegenMcpConfig);
    const registry = new Map<string, (args: any) => Promise<any>>();
    const transport = {
      registerTool: (
        name: string,
        _cfg: unknown,
        handler: (args: any) => Promise<any>,
      ) => registry.set(name, handler),
    } as unknown as McpServer;
    registerToplegenTools(transport, client, 'portal');
    assert.equal(registry.has('resolve_customer_po_buyer'), false);
    registerToplegenTools(transport, client, 'tenant');
    const file = {
      fileName: 'buyer.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('Separate buyer evidence').toString('base64'),
    };
    const key = 'durable-proof-key';
    const orderId = '52e8555d-a299-4cab-b26a-3574f3306950';
    const proof = await registry.get('attach_customer_po_buyer_evidence')!({
      orderId,
      idempotencyKey: key,
      file,
    });
    assert.equal(proof.structuredContent.result.id, 'proof');
    assert.equal(
      calls[0].path,
      '/api/v1/sales-orders/' + orderId + '/customer-evidence',
    );
    assert.equal(calls[0].key, key);
    assert.equal(
      await (calls[0].fields.get('file') as File).text(),
      'Separate buyer evidence',
    );
    const payload = {
      previewId: orderId,
      previewHash: 'a'.repeat(64),
      acknowledgedLineIds: [],
    };
    await registry.get('apply_customer_po_import')!({
      confirmed: true,
      idempotencyKey: key,
      ...payload,
      files: [{ ...file, fileId: 'first' }],
    });
    assert.deepEqual(
      JSON.parse(String(calls[1].fields.get('payload'))),
      payload,
    );
    assert.deepEqual(JSON.parse(String(calls[1].fields.get('fileIds'))), [
      'first',
    ]);
    assert.equal((calls[1].fields.get('files') as File).name, 'buyer.txt');
    await registry.get('apply_customer_po_import')!({
      confirmed: true,
      idempotencyKey: key,
      ...payload,
      files: [],
    });
    assert.equal(calls[2].key, key);
    assert.equal(calls[2].fields.has('files'), false);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
