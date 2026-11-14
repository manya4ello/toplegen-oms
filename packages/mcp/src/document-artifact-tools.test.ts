import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { McpServer } from '@modelcontextprotocol/server';
import type { ToplegenClient } from './client.js';
import { registerToplegenTools } from './tools.js';
import { artifactPublishSchema, artifactUnpublishSchema } from './document-artifact-schema.js';
const uuid = '00000000-0000-0000-0000-000000000001';
const confirmation = { operationId: uuid, expectedRevision: 0, sourceUpdatedAt: '2026-10-23T00:00:00.000Z', sourceFingerprint: 'a'.repeat(64), attachmentId: uuid, attachmentHash: 'b'.repeat(64), attachmentSize: 100, confirmed: true };
function harness(failure = false, mode: 'tenant' | 'portal' = 'tenant') {
  const registry = new Map<string, { config: any; handler: (args: any) => Promise<any> }>();
  const calls: any[] = [];
  const server = { registerTool: (name: string, config: any, handler: any) => registry.set(name, { config, handler }) } as unknown as McpServer;
  const client = { get: async (path: string, options: unknown) => { calls.push({ method: 'GET', path, options }); return { revision: 1 }; },
    post: async (path: string, body: unknown, options: unknown) => { calls.push({ method: 'POST', path, body, options }); if (failure) throw new TypeError('Lost acknowledgement'); return { revision: 1 }; } } as unknown as ToplegenClient;
  registerToplegenTools(server, client, mode);
  return { registry, calls };
}
describe('document artifact tenant tools', () => {
  it('has strict explicit confirmation and native decimal/version/hash inputs', () => {
    assert.equal(artifactPublishSchema.safeParse(confirmation).success, true);
    for (const invalid of [{ ...confirmation, confirmed: false }, { ...confirmation, extra: true }, { ...confirmation, expectedRevision: -1 }, { ...confirmation, sourceUpdatedAt: 'not-a-date' }, { ...confirmation, attachmentSize: 0 }]) assert.equal(artifactPublishSchema.safeParse(invalid).success, false);
    assert.equal(artifactUnpublishSchema.safeParse(confirmation).success, false);
  });
  it('keeps all six tools out of portal registry', () => {
    const tenant = harness(), portal = harness(false, 'portal');
    const names = [...tenant.registry.keys()].filter(name => name.startsWith('document_artifact_'));
    assert.equal(names.length, 6); names.forEach(name => assert.equal(portal.registry.has(name), false));
  });
  it('sends exact command once and returns explicit GET recovery after lost acknowledgement', async () => {
    const { registry, calls } = harness(true);
    const result = await registry.get('document_artifact_confirm')!.handler({ kind: 'fiscal_document', sourceId: uuid, confirmation });
    assert.equal(result.isError, true); assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, confirmation);
    assert.equal(calls[0].options.timeoutMs, 30000);
    assert.deepEqual(result.structuredContent.recovery, { tool: 'document_artifact_get', arguments: { kind: 'fiscal_document', sourceId: uuid, operationId: uuid }, method: 'GET' });
    await registry.get('document_artifact_get')!.handler(result.structuredContent.recovery.arguments);
    assert.deepEqual(calls.map(call => call.method), ['POST', 'GET']);
  });
  it('prepare never invokes confirm and does not infer consent', async () => {
    const { registry, calls } = harness();
    await registry.get('document_artifact_prepare')!.handler({ kind: 'linked_document', sourceId: uuid, selection: { attachmentId: uuid } });
    assert.equal(calls.length, 1); assert.match(calls[0].path, /\/prepare$/); assert.deepEqual(calls[0].body, { attachmentId: uuid });
    assert.equal(registry.get('document_artifact_confirm')!.config.inputSchema.safeParse({ kind: 'linked_document', sourceId: uuid, confirmation: { ...confirmation, confirmed: undefined } }).success, false);
  });
});
