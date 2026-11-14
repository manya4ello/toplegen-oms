import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { ToplegenApiError, type ToplegenClient } from './client.js';
import { ok, fail } from './tool-result.js';
import { artifactUuid, artifactKindSchema, artifactPrepareSchema, artifactPublishSchema, artifactUnpublishSchema, artifactResponseSchemas } from './document-artifact-schema.js';

export function registerDocumentArtifactTools(server: McpServer, client: ToplegenClient) {
  const address = { kind: artifactKindSchema, sourceId: artifactUuid };
  const base = (kind: string, sourceId?: string) => `/api/v1/documents/artifacts/${encodeURIComponent(kind)}${sourceId ? '/' + encodeURIComponent(sourceId) : ''}`;
  const read = async (path: string, query: Record<string, string | undefined> = {}) => {
    try { return ok(await client.get(path, { query, timeoutMs: 30_000 })); } catch (error) { return fail(error); }
  };
  const mutate = async (kind: string, sourceId: string, verb: string, command: { operationId: string }) => {
    try { return ok(await client.post(`${base(kind, sourceId)}/${verb}`, command, { timeoutMs: 30_000 })); }
    catch (error) {
      if (error instanceof ToplegenApiError && error.status < 500) return fail(error);
      const payload = { outcome: 'uncertain', acknowledgement: 'unknown', command,
        recovery: { tool: 'document_artifact_get', arguments: { kind, sourceId, operationId: command.operationId }, method: 'GET' },
        message: 'Preserve the exact command. Read current mapping; unknown_or_superseded does not prove rollback. Never retry automatically. A superseded publication must not be replayed.' };
      return { ...ok(payload), structuredContent: payload, isError: true };
    }
  };
  server.registerTool('document_artifact_sources', {
    title: 'List publishable document sources',
    outputSchema: z.strictObject({ result: artifactResponseSchemas.DocumentArtifactSources }),
    description: 'Employee-only fiscal/linked sources filtered by current native publication and CRM authority. Follow nextCursor even when items is empty. No writes or provider calls.',
    inputSchema: z.strictObject({ kind: artifactKindSchema, after: artifactUuid.optional() }),
  }, async ({ kind, after }) => read(base(kind), { after }));
  server.registerTool('document_artifact_candidates', {
    title: 'List existing PDF candidates for one document',
    outputSchema: z.strictObject({ result: artifactResponseSchemas.DocumentArtifactCandidates }),
    description: 'Only exact-parent ready stored PDFs under current attachment read authority. Listing or selection never publishes. Candidate bytes are verified during prepare and download.',
    inputSchema: z.strictObject({ ...address, after: artifactUuid.optional() }),
  }, async ({ kind, sourceId, after }) => read(`${base(kind, sourceId)}/candidates`, { after }));
  server.registerTool('document_artifact_get', {
    title: 'Read current document publication or recover acknowledgement',
    outputSchema: z.strictObject({ result: artifactResponseSchemas.DocumentArtifactState }),
    description: 'Read current source and mapping revision. Optional caller operationId returns current/unknown_or_superseded acknowledgement. No writes, provider calls or automatic retry. check_on_download means bytes will be verified on download, not guaranteed availability.',
    inputSchema: z.strictObject({ ...address, operationId: artifactUuid.optional() }),
  }, async ({ kind, sourceId, operationId }) => read(base(kind, sourceId), { operationId }));
  server.registerTool('document_artifact_prepare', {
    title: 'Prepare an existing PDF for publication review',
    outputSchema: z.strictObject({ result: artifactResponseSchemas.DocumentArtifactPrepared }),
    description: 'Verify exact stored PDF bytes and return source/recipient/file plus displayed revision and confirmation fields. Does not publish. This is operator-verified provenance, not provider attestation or retrieval. Review returned recipient/document/file before a separate explicit confirm.',
    inputSchema: z.strictObject({ ...address, selection: artifactPrepareSchema }),
  }, async ({ kind, sourceId, selection }) => {
    try { return ok(await client.post(`${base(kind, sourceId)}/prepare`, selection, { timeoutMs: 30_000 })); } catch (error) { return fail(error); }
  });
  server.registerTool('document_artifact_confirm', {
    title: 'Explicitly publish the reviewed document PDF',
    outputSchema: z.strictObject({ result: artifactResponseSchemas.DocumentArtifactState }),
    description: 'Only after explicit user approval of prepared recipient/document/file. confirmation.confirmed must be true. Persist a caller-owned operation UUID and exact prepared fields before submitting. Rechecks current versions, permissions and bytes; stale operations cannot resurrect an unpublished mapping. On uncertain response use GET only, never automatic retry. No financial/provider mutations.',
    inputSchema: z.strictObject({ ...address, confirmation: artifactPublishSchema }),
  }, async ({ kind, sourceId, confirmation }) => mutate(kind, sourceId, 'confirm', confirmation));
  server.registerTool('document_artifact_unpublish', {
    title: 'Explicitly withdraw a published document PDF',
    outputSchema: z.strictObject({ result: artifactResponseSchemas.DocumentArtifactState }),
    description: 'Only after explicit user approval. Use current GET revision/source version/fingerprint with confirmed:true and a new persisted operation UUID. Withdraws publication, not source document or file. GET recovers uncertain acknowledgement; never auto retry.',
    inputSchema: z.strictObject({ ...address, confirmation: artifactUnpublishSchema }),
  }, async ({ kind, sourceId, confirmation }) => mutate(kind, sourceId, 'unpublish', confirmation));
}

