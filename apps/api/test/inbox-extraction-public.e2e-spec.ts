import type { App } from 'supertest/types';
import { InboxExtractionActionsService } from '../src/inbox/inbox-extraction-actions.service';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { signToken } from '../src/auth/auth.token';
import type { AuthUser, PermissionCode } from '../src/auth/auth.types';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import { TenantContextService } from '../src/common/tenant-context.service';
import { RequestContextService } from '../src/common/request-context.service';
import { DeploymentProfileService } from '../src/common/deployment-profile.service';
import { PrismaService } from '../src/database/prisma.service';
import { AuditService } from '../src/users/audit.service';
import { EmailConnectorAccessService } from '../src/email/email-connector-access.service';
import { AttachmentsService } from '../src/attachments/attachments.service';
import { InboxService } from '../src/inbox/inbox.service';
import { InboxOutcomeService } from '../src/inbox/inbox-outcome.service';
import { InboxExtractionService } from '../src/inbox/inbox-extraction.service';
import { InboxExtractionReviewService } from '../src/inbox/inbox-extraction-review.service';
import { InboxExtractionController } from '../src/inbox/inbox-extraction.controller';
import { InboxExtractionSourceService } from '../src/inbox/extraction/inbox-extraction-source.service';
import { ProductMatcherService } from '../src/inbox/extraction/product-matcher.service';
import { CompanyMatcherService } from '../src/inbox/extraction/company-matcher.service';
import { InboxCandidateRerankProvider } from '../src/inbox/extraction/inbox-candidate-rerank.provider';
import { EmailExtractionSettingsService } from '../src/settings/email-extraction-settings.service';
import { PublicInboxController } from '../src/public-api/public-inbox.controller';
import { PublicEmailExtractionSettingsController } from '../src/public-api/public-email-extraction-settings.controller';

// Run explicitly against an owner-created disposable DB with all migrations:
// FEAT066_INBOX_EXTRACTION_PUBLIC_E2E=true DATABASE_AUTO_CONNECT=true
// DATABASE_URL=TEST_POSTGRES_URL=<same disposable DB>, TENANT_GUARD_GLOBAL=true.
// No authentication/permission/mailbox/source/matcher/persistence override.
// Only AI output is synthetic; this proves neither provider quality nor billing.
// The child uses the existing packages/mcp tsx + SDK, with real tools/call
// validation over linked SDK transports and native fetch to this HTTP listener.
const describePg =
  process.env.FEAT066_INBOX_EXTRACTION_PUBLIC_E2E === 'true'
    ? describe
    : describe.skip;
const SKU = `PUBLIC-${randomUUID()}`;
const BODY = `Quote ${SKU} 2`;
const mcpScript = `
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerToplegenTools } from './src/tools.ts';
import { ToplegenClient } from './src/client.ts';
let raw = ''; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
const nativeFetch = globalThis.fetch;
let writes = 0;
globalThis.fetch = async (url, init) => {
  const writing = init?.method === 'POST' || init?.method === 'PATCH';
  if (writing) writes++;
  const response = await nativeFetch(url, init);
  if (writing && input.loseAcknowledgement) {
    await response.text();
    throw new TypeError('Synthetic response lost after server commit');
  }
  return response;
};
const server = new McpServer({ name: 'feat066-public-proof', version: '1' });
registerToplegenTools(server, new ToplegenClient({ baseUrl: input.baseUrl, token: input.token, authMode: 'tenant' }), 'tenant');
const client = new Client({ name: 'feat066-proof-client', version: '1' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
try {
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const result = await client.callTool({ name: input.name, arguments: input.arguments });
  process.stdout.write(JSON.stringify({ result, writes }));
} finally { await client.close(); await server.close(); }
`;

describePg(
  'FEAT-066 actual MCP → public HTTP → shared PostgreSQL extraction',
  () => {
    jest.setTimeout(30_000);
    const tenantId = randomUUID();
    const foreignTenantId = randomUUID();
    const tenantSlug = (id: string) =>
      `public-${id.replace(/-/g, '').slice(0, 23)}`;
    const operatorRole = `public-operator-${tenantId}`;
    const readerRole = `public-reader-${tenantId}`;
    const secret = `synthetic-public-${randomUUID()}`;
    const oldSecret = process.env.AUTH_SESSION_SECRET;
    const profile = new DeploymentProfileService({
      DEPLOYMENT_PROFILE: 'single_company',
      NODE_ENV: 'test',
      SINGLE_COMPANY_TENANT_NAME: 'Synthetic',
      SINGLE_COMPANY_TENANT_SLUG: tenantSlug(tenantId),
    });
    const tenant = new TenantContextService(profile);
    const context = new RequestContextService();
    const operator = {
      id: randomUUID(),
      tenantId,
      login: `operator-${tenantId}`,
      displayName: 'Synthetic operator',
      roles: [operatorRole],
      permissions: [] as PermissionCode[],
    };
    const reader = {
      ...operator,
      id: randomUUID(),
      login: `reader-${tenantId}`,
      roles: [readerRole],
    };
    const foreign = {
      ...operator,
      id: randomUUID(),
      tenantId: foreignTenantId,
      login: `foreign-${tenantId}`,
    };
    let prisma: PrismaService;
    let auth: AuthService;
    let policy: EmailExtractionSettingsService;
    let extraction: InboxExtractionService;
    let app: INestApplication<App>;
    let baseUrl: string;
    let operatorPat: string;
    let readerPat: string;
    let connectorId: string;
    let readerGrantId: string;
    let operatorGrantId: string;
    let companyId: string;
    const provider = jest.fn(() =>
      Promise.resolve({
        id: 'synthetic-completion',
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                items: [
                  {
                    rawText: SKU,
                    sku: SKU,
                    quantity: 2,
                    confidence: 0.9,
                    evidence: {
                      sourceId: 'body',
                      windowId: 'body:w0',
                      quote: BODY,
                      occurrence: 0,
                    },
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
    const owned = { tenantId: { in: [tenantId, foreignTenantId] } };
    const inTenant = <T>(fn: () => T) => tenant.run(tenantId, fn);
    const url = (
      fixture: { threadId: string; messageId: string },
      internal = false,
    ) =>
      `${internal ? '/inbox/threads' : '/api/v1/inbox'}/${fixture.threadId}/messages/${fixture.messageId}/extraction`;

    beforeAll(async () => {
      if (
        !process.env.DATABASE_URL ||
        process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
        process.env.DATABASE_AUTO_CONNECT !== 'true'
      ) {
        throw new Error(
          'Public extraction E2E requires one explicit disposable DATABASE_URL/TEST_POSTGRES_URL and auto-connect',
        );
      }
      process.env.AUTH_SESSION_SECRET = secret;
      profile.selectTenant(tenantId);
      prisma = new PrismaService(tenant);
      await prisma.connectIfConfigured();
      for (const id of [tenantId, foreignTenantId])
        await prisma.tenant.create({
          data: {
            id,
            name: 'FEAT066 public synthetic',
            slug: tenantSlug(id),
            defaultCurrency: 'ILS',
            trialEndsAt: new Date('2030-01-01'),
            isTestTenant: true,
          },
        });
      const operatorPermissions: PermissionCode[] = [
        'inbox.read',
        'inbox.write',
        'ai.use',
        'products.read',
        'companies.read',
        'settings.read',
        'settings.manage',
      ];
      const readerPermissions: PermissionCode[] = [
        'inbox.read',
        'products.read',
        'settings.read',
      ];
      await inTenant(() =>
        prisma.authRole.createMany({
          data: [
            {
              code: operatorRole,
              tenantId,
              displayName: 'Synthetic operator',
              description: 'Owned public E2E role',
              isSystem: false,
              permissionsJson: operatorPermissions,
            },
            {
              code: readerRole,
              tenantId,
              displayName: 'Synthetic reader',
              description: 'Owned public E2E role',
              isSystem: false,
              permissionsJson: readerPermissions,
            },
          ],
        }),
      );
      for (const user of [operator, reader, foreign])
        await tenant.run(user.tenantId, () =>
          prisma.authUser.create({
            data: {
              id: user.id,
              tenantId: user.tenantId,
              login: user.login,
              displayName: user.displayName,
              rolesJson: user.roles,
              // Deliberately untrusted stored/token arrays must not grant authority.
              permissionsJson: operatorPermissions,
              principalType: 'human',
            },
          }),
        );
      const audit = new AuditService(prisma, tenant, context);
      auth = new AuthService(
        prisma,
        audit,
        {} as never,
        tenant,
        {} as never,
        {} as never,
        undefined,
        profile,
      );
      await inTenant(() => auth.reloadFromDb());
      const signed = signToken(operator as AuthUser, secret);
      const actualOperator = await inTenant(() => auth.getCurrentUser(signed));
      expect(new Set(actualOperator.permissions)).toEqual(
        new Set(operatorPermissions),
      );
      const actualReader = await inTenant(() =>
        auth.getCurrentUser(signToken(reader as AuthUser, secret)),
      );
      expect(new Set(actualReader.permissions)).toEqual(
        new Set(readerPermissions),
      );
      operatorPat = (
        await inTenant(() =>
          auth.createApiToken(
            actualOperator,
            { name: 'Synthetic public proof' },
            undefined,
            {
              source: 'session',
              actorUserId: actualOperator.id,
              sessionId: 'synthetic-fixture-session',
              authorizationEpoch: 0,
            },
          ),
        )
      ).token;
      readerPat = (
        await inTenant(() =>
          auth.createApiToken(
            actualReader,
            { name: 'Synthetic reader proof' },
            undefined,
            {
              source: 'session',
              actorUserId: actualReader.id,
              sessionId: 'synthetic-fixture-session',
              authorizationEpoch: 0,
            },
          ),
        )
      ).token;
      const connector = await inTenant(() =>
        prisma.emailConnector.create({
          data: {
            tenantId,
            provider: 'GOOGLE',
            providerMailboxId: `public-${tenantId}`,
            canonicalEmail: 'mailbox@example.com',
            ownership: 'ORGANIZATION',
            lifecycle: 'ACTIVE',
          },
        }),
      );
      connectorId = connector.id;
      for (const user of [operator, reader]) {
        const grant = await inTenant(() =>
          prisma.emailConnectorGrant.create({
            data: { tenantId, connectorId, userId: user.id, canRead: true },
          }),
        );
        if (user.id === reader.id) readerGrantId = grant.id;
        else operatorGrantId = grant.id;
      }
      const company = await inTenant(() =>
        prisma.crmCompany.create({
          data: {
            tenantId,
            legalName: 'Synthetic sender',
            displayName: 'Synthetic sender',
          },
        }),
      );
      companyId = company.id;
      await inTenant(() =>
        prisma.crmContact.create({
          data: {
            companyId,
            fullName: 'Synthetic contact',
            email: 'sender@example.com',
          },
        }),
      );
      await inTenant(() =>
        prisma.catalogProduct.create({
          data: {
            tenantId,
            internalCode: SKU,
            defaultName: 'Synthetic product',
            baseUomCode: 'pcs',
          },
        }),
      );
      const access = new EmailConnectorAccessService(prisma);
      const attachments = new AttachmentsService(
        prisma,
        audit,
        tenant,
        undefined,
        access,
      );
      const inbox = new InboxService(
        {} as never,
        prisma,
        audit,
        tenant,
        {} as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        access,
      );
      const source = new InboxExtractionSourceService(
        prisma,
        attachments,
        {} as never,
        access,
      );
      const factory = {
        isAvailable: () => Promise.resolve(true),
        getClientBundle: () =>
          Promise.resolve({
            config: { model: 'synthetic-model', providerCode: 'synthetic' },
            client: { chat: { completions: { create: provider } } },
          }),
      };
      policy = new EmailExtractionSettingsService(prisma, tenant, audit);
      extraction = new InboxExtractionService(
        inbox,
        prisma,
        factory as never,
        source,
        access,
        attachments,
        policy,
        new ProductMatcherService(prisma, tenant),
        new CompanyMatcherService(prisma, tenant),
        new InboxCandidateRerankProvider(factory as never),
      );
      const module = await Test.createTestingModule({
        controllers: [
          PublicInboxController,
          InboxExtractionController,
          PublicEmailExtractionSettingsController,
        ],
        providers: [
          AuthGuard,
          PermissionsGuard,
          // Bind real authentication without invoking unrelated startup/seeding.
          {
            provide: AuthService,
            useValue: {
              authenticateBearerToken: auth.authenticateBearerToken.bind(auth),
            },
          },
          { provide: RequestContextService, useValue: context },
          {
            provide: InboxService,
            useValue: {
              requireThreadCapability:
                inbox.requireThreadCapability.bind(inbox),
            },
          },
          { provide: InboxOutcomeService, useValue: {} },
          { provide: InboxExtractionService, useValue: extraction },
          { provide: InboxExtractionActionsService, useValue: {} },
          {
            provide: InboxExtractionReviewService,
            useValue: new InboxExtractionReviewService(
              prisma,
              source,
              access,
              attachments,
              audit,
              policy,
            ),
          },
          { provide: EmailExtractionSettingsService, useValue: policy },
        ],
      }).compile();
      app = module.createNestApplication<INestApplication<App>>();
      app.use((_req: unknown, _res: unknown, next: () => void) =>
        tenant.run(tenantId, () =>
          context.run({ requestId: `public-${randomUUID()}` }, next),
        ),
      );
      await app.listen(0, '127.0.0.1');
      baseUrl = await app.getUrl();
    });
    afterAll(async () => {
      try {
        await app?.close();
      } finally {
        if (prisma) {
          // Immutable source rows are intentionally retained in the owner's
          // disposable DB, as in the existing FEAT066 PG contracts.
          await prisma.emailExtractedItem.deleteMany({ where: owned });
          await prisma.emailExtractionJob.deleteMany({ where: owned });
          await prisma.$disconnect();
        }
        if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
        else process.env.AUTH_SESSION_SECRET = oldSecret;
      }
    });
    beforeEach(() => {
      provider.mockClear();
    });

    async function fixture(foreignTenant = false) {
      const id = foreignTenant ? foreignTenantId : tenantId;
      const thread = await tenant.run(id, () =>
        prisma.salesIntakeThread.create({
          data: {
            tenantId: id,
            sourceType: 'email',
            subject: 'Owned public proof',
            status: 'new',
          },
        }),
      );
      const message = await tenant.run(id, () =>
        prisma.salesIntakeMessage.create({
          data: {
            threadId: thread.id,
            channel: 'email',
            connectorId: foreignTenant ? null : connectorId,
            direction: 'incoming',
            bodyText: BODY,
            senderText: 'sender@example.com',
            receivedAt: new Date(),
            emailAttachmentDescriptorCount: 0,
            emailAttachmentDescriptorHash: 'sealed-empty',
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDescriptorStatus: 'accepted',
            emailAttachmentDeclaredTotalSize: 0n,
          },
        }),
      );
      return { threadId: thread.id, messageId: message.id };
    }
    type ExtractionRead = {
      status: string;
      generation: number;
      currentSourceHash: string;
      items: { id: string }[];
      matching: { sender: { candidates: unknown[] } };
    };
    type PolicyRead = Awaited<
      ReturnType<EmailExtractionSettingsService['getPolicy']>
    >;
    type ToolResult<T> = {
      result: {
        structuredContent?: { result: T; status?: number };
        isError?: boolean;
      };
      writes: number;
    };
    async function mcp<T = ExtractionRead>(
      name: string,
      args: Record<string, unknown>,
      token = operatorPat,
      loseAcknowledgement = false,
    ) {
      const cwd = path.resolve(__dirname, '../../../packages/mcp');
      return new Promise<ToolResult<T>>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '-e', mcpScript],
          {
            cwd,
            env: { ...process.env, TSX_DISABLE_CACHE: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error('MCP child timed out'));
        }, 20_000);
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0)
            reject(new Error(`MCP child failed (${code}): ${stderr}`));
          else {
            try {
              resolve(JSON.parse(stdout) as ToolResult<T>);
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          }
        });
        child.stdin.end(
          JSON.stringify({
            baseUrl,
            token,
            name,
            arguments: args,
            loseAcknowledgement,
          }),
        );
      });
    }
    async function get(
      f: Awaited<ReturnType<typeof fixture>>,
      token = operatorPat,
      internal = false,
    ) {
      return (
        await request(app.getHttpServer())
          .get(url(f, internal))
          .set('Authorization', `Bearer ${token}`)
          .expect(200)
      ).body as ExtractionRead;
    }

    it('runs actual MCP with PAT, preserves internal/public IDs and reuses completed rerank=true with zero provider calls', async () => {
      const f = await fixture();
      const before = await mcp('inbox_extraction_get', f);
      expect(before.writes).toBe(0);
      expect(before.result.structuredContent?.result.status).toBe(
        'not_started',
      );
      expect(provider).not.toHaveBeenCalled();
      const run = await mcp('inbox_extraction_run', {
        ...f,
        confirmed: true,
        rerank: false,
      });
      expect(run.writes).toBe(1);
      expect(run.result.isError).not.toBe(true);
      const result = run.result.structuredContent!.result;
      expect(result).toMatchObject({
        status: 'completed',
        generation: 1,
        items: [{ sku: SKU, matchStatus: 'matched' }],
      });
      expect(result.matching.sender.candidates).toEqual(
        expect.arrayContaining([expect.objectContaining({ companyId })]),
      );
      expect(provider).toHaveBeenCalledTimes(1);
      expect(await get(f)).toEqual(await get(f, operatorPat, true));
      const signedRead = await get(f, signToken(operator as AuthUser, secret));
      expect(signedRead.items.map((item: { id: string }) => item.id)).toEqual(
        result.items.map((item: { id: string }) => item.id),
      );
      provider.mockClear();
      const replay = await mcp('inbox_extraction_run', {
        ...f,
        confirmed: true,
        rerank: true,
      });
      expect(replay.result.structuredContent?.result).toEqual(result);
      expect(provider).not.toHaveBeenCalled();
      const visible = await get(f, readerPat);
      expect(visible.items.map((item: { id: string }) => item.id)).toEqual(
        result.items.map((item: { id: string }) => item.id),
      );
      expect(visible.matching.sender).toMatchObject({
        status: 'not_evaluated',
        reason: 'companies_permission_required',
      });
      expect(JSON.stringify(visible.matching.sender)).not.toMatch(
        /Synthetic sender|Synthetic contact|companyId|contactId|scannedCount|saturated/,
      );
    });
    it('reports a committed lost POST acknowledgement once and recovers the same saved generation via canonical GET', async () => {
      const f = await fixture();
      const lost = await mcp(
        'inbox_extraction_run',
        { ...f, confirmed: true },
        operatorPat,
        true,
      );
      expect(lost).toMatchObject({
        writes: 1,
        result: {
          isError: true,
          structuredContent: {
            outcome: 'uncertain',
            recovery: {
              tool: 'inbox_extraction_get',
              method: 'GET',
              arguments: f,
            },
          },
        },
      });
      expect(provider).toHaveBeenCalledTimes(1);
      const recovered = await mcp('inbox_extraction_get', f);
      expect(recovered.writes).toBe(0);
      const saved = await prisma.emailExtractionJob.findUniqueOrThrow({
        where: { tenantId_messageId: { tenantId, messageId: f.messageId } },
        include: { items: true },
      });
      expect(recovered.result.structuredContent?.result).toMatchObject({
        extractionId: saved.id,
        generation: 1,
        items: [{ id: saved.items[0]!.id }],
      });
      expect(provider).toHaveBeenCalledTimes(1);
    });
    it('forwards complete refresh arguments once and returns stale-generation409 without another provider call', async () => {
      const f = await fixture();
      await mcp('inbox_extraction_run', { ...f, confirmed: true });
      const saved = await get(f);
      const refresh = {
        ...f,
        confirmed: true,
        mode: 'refresh_sources',
        expectedGeneration: saved.generation,
        expectedSourceHash: saved.currentSourceHash,
        rerank: false,
      };
      const next = await mcp('inbox_extraction_run', refresh);
      expect(next.result.structuredContent?.result.generation).toBe(2);
      expect(provider).toHaveBeenCalledTimes(2);
      const stale = await mcp('inbox_extraction_run', refresh);
      expect(stale).toMatchObject({
        writes: 1,
        result: { isError: true, structuredContent: { status: 409 } },
      });
      expect(provider).toHaveBeenCalledTimes(2);
    });
    it('denies missing current permissions, missing/foreign source and revoked mailbox before provider or job write', async () => {
      const f = await fixture();
      const denied = await mcp(
        'inbox_extraction_run',
        { ...f, confirmed: true },
        readerPat,
      );
      expect(denied.result.structuredContent).toMatchObject({
        status: 403,
        error: { code: 'MISSING_PERMISSION' },
      });
      await request(app.getHttpServer()).get(url(f)).expect(401);
      await prisma.authUser.update({
        where: { id: operator.id },
        data: { rolesJson: [readerRole] },
      });
      try {
        // The previously issued PAT cannot retain the operator's old authority.
        const revoked = await mcp(
          'inbox_extraction_run',
          { ...f, confirmed: true },
          operatorPat,
        );
        expect(revoked.result.structuredContent).toMatchObject({
          status: 403,
          error: { code: 'MISSING_PERMISSION' },
        });
      } finally {
        await prisma.authUser.update({
          where: { id: operator.id },
          data: { rolesJson: [operatorRole] },
        });
      }
      for (const unavailable of [
        await fixture(true),
        { threadId: randomUUID(), messageId: randomUUID() },
      ]) {
        await request(app.getHttpServer())
          .post(url(unavailable))
          .set('Authorization', `Bearer ${operatorPat}`)
          .send({})
          .expect(404);
      }
      await prisma.emailConnectorGrant.update({
        where: { id: readerGrantId },
        data: { isActive: false },
      });
      try {
        await request(app.getHttpServer())
          .get(url(f))
          .set('Authorization', `Bearer ${readerPat}`)
          .expect(403);
      } finally {
        await prisma.emailConnectorGrant.update({
          where: { id: readerGrantId },
          data: { isActive: true },
        });
      }
      await prisma.emailConnectorGrant.update({
        where: { id: operatorGrantId },
        data: { isActive: false },
      });
      try {
        await request(app.getHttpServer())
          .post(url(f))
          .set('Authorization', `Bearer ${operatorPat}`)
          .send({})
          .expect(403);
      } finally {
        await prisma.emailConnectorGrant.update({
          where: { id: operatorGrantId },
          data: { isActive: true },
        });
      }
      await request(app.getHttpServer())
        .get(url(f))
        .set(
          'Authorization',
          `Bearer ${signToken(foreign as AuthUser, secret)}`,
        )
        .expect(401);
      const payload = Buffer.from(
        JSON.stringify({
          type: 'portal',
          sub: reader.id,
          activeTenantId: tenantId,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      ).toString('base64url');
      const portal = `${payload}.${createHmac('sha256', `portal:${secret}`).update(payload).digest('base64url')}`;
      await request(app.getHttpServer())
        .post(url(f))
        .set('Authorization', `Bearer ${portal}`)
        .send({})
        .expect(401);
      await request(app.getHttpServer())
        .patch('/api/v1/settings/email-extraction')
        .set('Authorization', `Bearer ${portal}`)
        .send({})
        .expect(401);
      expect(provider).not.toHaveBeenCalled();
      expect(
        await prisma.emailExtractionJob.count({
          where: { tenantId, messageId: f.messageId },
        }),
      ).toBe(0);
    });
    it('uses the same policy hashes/CAS/audit and reports a committed lost PATCH without replay', async () => {
      const read = await mcp<PolicyRead>('email_extraction_settings_get', {});
      const current = read.result.structuredContent!.result;
      expect(current).toEqual(
        await inTenant(() => policy.getPolicy(operator as AuthUser)),
      );
      const body = {
        confirmed: true,
        expectedPolicyHash: current.policyHash,
        confidenceThreshold: 0.95,
        falseSkuPatterns: [' Private ', 'private'],
      };
      const saved = await mcp<PolicyRead>(
        'email_extraction_settings_update',
        body,
      );
      expect(saved.result.structuredContent?.result).toMatchObject({
        revision: current.revision + 1,
        confidenceThreshold: 0.95,
        falseSkuPatterns: ['private'],
      });
      const stale = await mcp<PolicyRead>(
        'email_extraction_settings_update',
        body,
      );
      expect(stale.result.structuredContent).toMatchObject({
        status: 409,
        error: { code: 'EMAIL_EXTRACTION_POLICY_CONFLICT' },
      });
      const next = {
        ...body,
        expectedPolicyHash: saved.result.structuredContent!.result.policyHash,
        confidenceThreshold: 0.85,
      };
      const lost = await mcp(
        'email_extraction_settings_update',
        next,
        operatorPat,
        true,
      );
      expect(lost).toMatchObject({
        writes: 1,
        result: {
          structuredContent: {
            outcome: 'uncertain',
            recovery: { tool: 'email_extraction_settings_get', method: 'GET' },
          },
        },
      });
      const recovered = await mcp<PolicyRead>(
        'email_extraction_settings_get',
        {},
      );
      expect(recovered.result.structuredContent?.result).toMatchObject({
        revision: current.revision + 2,
        confidenceThreshold: 0.85,
      });
      const audits = await prisma.authAuditEvent.findMany({
        where: { tenantId, action: 'settings.email_extraction_updated' },
      });
      expect(audits).toHaveLength(2);
      expect(audits.every((event) => event.actorUserId === operator.id)).toBe(
        true,
      );
      const denied = await mcp(
        'email_extraction_settings_update',
        next,
        readerPat,
      );
      expect(denied.result.structuredContent).toMatchObject({ status: 403 });
      expect(provider).not.toHaveBeenCalled();
    });
    it('executes the public throttle: ten POSTs reuse one generation, the eleventh is429 with no provider/write', async () => {
      const module = await Test.createTestingModule({
        imports: [ThrottlerModule.forRoot([{ limit: 1000, ttl: 600_000 }])],
        controllers: [PublicInboxController],
        providers: [
          AuthGuard,
          PermissionsGuard,
          ThrottlerGuard,
          {
            provide: AuthService,
            useValue: {
              authenticateBearerToken: auth.authenticateBearerToken.bind(auth),
            },
          },
          { provide: RequestContextService, useValue: context },
          { provide: InboxService, useValue: {} },
          { provide: InboxOutcomeService, useValue: {} },
          { provide: InboxExtractionService, useValue: extraction },
          { provide: InboxExtractionActionsService, useValue: {} },
          {
            provide: InboxExtractionReviewService,
            useValue: app.get<InboxExtractionReviewService>(
              InboxExtractionReviewService,
            ),
          },
        ],
      }).compile();
      const throttled = module.createNestApplication<INestApplication<App>>();
      throttled.use((_req: unknown, _res: unknown, next: () => void) =>
        tenant.run(tenantId, () =>
          context.run({ requestId: 'synthetic-throttle' }, next),
        ),
      );
      throttled.useGlobalGuards(module.get(ThrottlerGuard));
      try {
        await throttled.listen(0, '127.0.0.1');
        const f = await fixture();
        let extractionId: string | undefined;
        for (let index = 0; index < 10; index++) {
          const response = await request(throttled.getHttpServer())
            .post(url(f))
            .set('Authorization', `Bearer ${operatorPat}`)
            .send({ rerank: true })
            .expect(201);
          if (index === 0)
            extractionId = (response.body as { extractionId: string })
              .extractionId;
          expect(response.body).toMatchObject({ extractionId, generation: 1 });
        }
        const before = await prisma.emailExtractionJob.findUniqueOrThrow({
          where: { tenantId_messageId: { tenantId, messageId: f.messageId } },
        });
        await request(throttled.getHttpServer())
          .post(url(f))
          .set('Authorization', `Bearer ${operatorPat}`)
          .send({ rerank: true })
          .expect(429);
        const after = await prisma.emailExtractionJob.findUniqueOrThrow({
          where: { tenantId_messageId: { tenantId, messageId: f.messageId } },
        });
        expect(after).toEqual(before);
        expect(provider).toHaveBeenCalledTimes(1);
      } finally {
        await throttled.close();
      }
    });
  },
);
