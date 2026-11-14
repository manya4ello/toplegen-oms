/**
 * Risk P-18: the set of intentionally public (no authentication guard) API routes is frozen.
 *
 * The API has no global auth guard: a handler is authenticated only if AuthGuard / InternalAuthGuard /
 * PortalAuthGuard sits on the class or the method, and a permission is enforced only if PermissionsGuard
 * runs AND the handler carries @RequirePermissions (PermissionsGuard lets a handler without permission
 * metadata through). So a new controller method that forgets @UseGuards is silently public.
 *
 * This test walks every `*.controller.ts`, reads the real Nest route + guard metadata and compares it
 * with the explicit lists below. Adding a public route (or dropping a guard) fails here until someone
 * consciously edits the allowlist in review.
 */
import * as fs from 'fs';
import * as path from 'path';
import 'reflect-metadata';

const AUTH_GUARDS = new Set([
  'AuthGuard',
  'InternalAuthGuard',
  'PortalAuthGuard',
]);
const REQUIRED_PERMISSIONS_KEY = 'required_permissions';
const HTTP_METHODS: Record<number, string> = {
  0: 'GET',
  1: 'POST',
  2: 'PUT',
  3: 'DELETE',
  4: 'PATCH',
  5: 'ALL',
  6: 'OPTIONS',
  7: 'HEAD',
};

interface RouteInfo {
  key: string;
  authenticated: boolean;
  staffAuth: boolean;
  permissionChecked: boolean;
}

function findControllerFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findControllerFiles(full));
    else if (entry.name.endsWith('.controller.ts')) out.push(full);
  }
  return out.sort();
}

function guardNames(target: object): string[] {
  const guards: unknown[] = Reflect.getMetadata('__guards__', target) ?? [];
  return guards.map((guard) =>
    typeof guard === 'function' ? guard.name : String(guard),
  );
}

function joinPath(...parts: Array<string | string[] | undefined>): string {
  const flat = parts.map((p) => (Array.isArray(p) ? p.join('|') : (p ?? '')));
  return (
    '/' +
    flat
      .map((p) => p.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/')
  );
}

function collectRoutes(): RouteInfo[] {
  const srcRoot = path.resolve(__dirname);
  const routes: RouteInfo[] = [];
  for (const file of findControllerFiles(srcRoot)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const exported of Object.values(mod)) {
      if (typeof exported !== 'function') continue;
      const controllerPath = Reflect.getMetadata('path', exported);
      if (controllerPath === undefined) continue; // not a @Controller class
      const classGuards = guardNames(exported);
      const classPermissions = Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        exported,
      );
      for (const name of Object.getOwnPropertyNames(exported.prototype)) {
        const handler = exported.prototype[name];
        if (typeof handler !== 'function') continue;
        const methodCode = Reflect.getMetadata('method', handler);
        if (methodCode === undefined) continue; // not a route handler
        const guards = [...classGuards, ...guardNames(handler)];
        const permissions =
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler) ??
          classPermissions;
        routes.push({
          key: `${HTTP_METHODS[methodCode as number] ?? methodCode} ${joinPath(controllerPath, Reflect.getMetadata('path', handler))} (${(exported as { name: string }).name}.${name})`,
          authenticated: guards.some((g) => AUTH_GUARDS.has(g)),
          staffAuth: guards.includes('AuthGuard'),
          permissionChecked:
            guards.includes('PermissionsGuard') &&
            Array.isArray(permissions) &&
            permissions.length > 0,
        });
      }
    }
  }
  return routes;
}

// Intentionally public routes: no auth guard on the class or the method.
// Adding a line here means "this route is meant to be reachable without a login" - justify it in review.
const PUBLIC_ROUTES_ALLOWLIST: string[] = [
  'GET /.well-known/oauth-authorization-server (McpOAuthController.authorizationServer)',
  'GET /.well-known/oauth-protected-resource (McpOAuthController.protectedResourceRoot)',
  'GET /.well-known/oauth-protected-resource/mcp (McpOAuthController.protectedResourceMcp)',
  'GET /admin/staff/invite/:token (AdminController.getInviteInfo)',
  'GET /api/v1/openapi.json (ApiContractController.getOpenApiDocument)',
  'GET /health (AppController.getHealth)',
  'GET /health (HealthController.check)',
  'GET /health/readiness (HealthController.readiness)',
  'GET /legal-documents/current/:docType (LegalDocumentsController.getCurrentVersion)',
  'GET /portal/auth/invite/:token (PortalAuthController.getInviteInfo)',
  'GET /tenants/check-slug (TenantsController.checkSlug)',
  // /test/* exists only when TEST_CLEANUP_SECRET is set (see app.module.ts); listed because the walk loads every controller.
  'GET /test/portal-invite-token (TestUtilsController.portalInviteToken)',
  'GET /users/invite/:token (UsersController.getInviteInfo)',
  'POST /admin/staff/invite/:token/accept (AdminController.acceptInvite)',
  'POST /auth/claim/:code (AuthController.claim)',
  'POST /auth/forgot-password (AuthController.forgotPassword)',
  'POST /auth/identity/confirm-email (AuthIdentityConfirmationController.confirm)',
  'POST /auth/login (AuthController.login)',
  'POST /auth/register (AuthController.register)',
  'POST /auth/reset-password (AuthController.resetPassword)',
  'POST /auth/session/refresh (AuthController.refreshSession)',
  'POST /internal-auth/forgot-password (InternalAuthController.forgotPassword)',
  'POST /internal-auth/login (InternalAuthController.login)',
  'POST /internal-auth/reset-password (InternalAuthController.resetPassword)',
  'POST /landing/ask (LandingAskController.ask)',
  'POST /messenger/webhook/telegram (MessengerController.webhookTelegram)',
  'POST /messenger/webhook/telegram/:bindingId (PortalTelegramWebhookController.receive)',
  'POST /oauth/register (McpOAuthController.register)',
  'POST /oauth/revoke (McpOAuthController.revoke)',
  'POST /oauth/token (McpOAuthController.token)',
  'POST /portal/auth/forgot-password (PortalAuthController.forgotPassword)',
  'POST /portal/auth/invite/:token/accept (PortalAuthController.acceptInvite)',
  'POST /portal/auth/login (PortalAuthController.login)',
  'POST /portal/auth/reset-password (PortalAuthController.resetPassword)',
  'POST /registration/apply (RegistrationController.apply)',
  'POST /test/create-procurement (TestUtilsController.createProcurement)',
  'POST /test/create-rfq (TestUtilsController.createRfq)',
  'POST /test/create-shipment (TestUtilsController.createShipment)',
  'POST /test/feat-141-vat/inspect (TestUtilsController.inspectQuotationVat)',
  'POST /test/feat-141-vat/setup (TestUtilsController.setupQuotationVat)',
  'POST /test/login (TestUtilsController.login)',
  'POST /test/reload-caches (TestUtilsController.reloadCaches)',
  'POST /test/setup (TestUtilsController.setup)',
  'POST /test/setup-users (TestUtilsController.setupUsers)',
  'POST /test/teardown (TestUtilsController.teardown)',
  'POST /test/u11-reference-portal/setup (TestUtilsController.setupU11ReferencePortal)',
  'POST /test/u15-commercial/setup (TestUtilsController.setupU15Commercial)',
  'POST /test/u18-management-picture/setup (TestUtilsController.setupU18ManagementPicture)',
  'POST /test/u5-rfq-intake/setup (TestUtilsController.setupU5RfqIntake)',
  'POST /users/invite/:token/accept (UsersController.acceptInvite)',
];

// Staff routes behind AuthGuard whose permission is NOT declared via @RequirePermissions + PermissionsGuard
// (PermissionsGuard lets such a handler through for any logged-in user). They are either "any signed-in user"
// by design (profile, own tokens, own mail connection) or check access inline. A new entry here means a new
// handler is open to every authenticated user - add @RequirePermissions unless that is truly intended.
const STAFF_AUTH_WITHOUT_PERMISSION_ALLOWLIST: string[] = [
  'DELETE /api/v1/tokens/:id (ApiTokensController.revoke)',
  'DELETE /attachments/:id (AttachmentsController.deleteAttachment)',
  'DELETE /email/connectors/:connectorId (EmailController.disconnectConnector)',
  'DELETE /email/oauth/authorizations/:authorizationId (EmailController.cancelOAuth)',
  'DELETE /email/smtp/connection (SmtpImapController.disconnect)',
  'DELETE /oauth/connections/:id (McpOAuthController.disconnect)',
  'GET /ai/actions (AiController.getActions)',
  'GET /api/v1/documents/artifacts/:kind (PublicDocumentArtifactsController.list)',
  'GET /api/v1/documents/artifacts/:kind/:id (PublicDocumentArtifactsController.read)',
  'GET /api/v1/documents/artifacts/:kind/:id/candidates (PublicDocumentArtifactsController.candidates)',
  'GET /api/v1/inventory/actions/lookup (PublicInventoryActionsController.lookup)',
  'GET /api/v1/inventory/capabilities (PublicInventoryActionsController.capabilities)',
  'GET /api/v1/tokens (ApiTokensController.list)',
  'GET /attachments/:id (AttachmentsController.getAttachment)',
  'GET /attachments/:id/download (AttachmentsController.downloadAttachment)',
  'GET /attachments/entity/:entityType/:entityId (AttachmentsController.listByEntity)',
  'GET /auth/me (AuthController.getMe)',
  'GET /documents/artifacts/:kind (DocumentArtifactController.list)',
  'GET /documents/artifacts/:kind/:id (DocumentArtifactController.read)',
  'GET /documents/artifacts/:kind/:id/candidates (DocumentArtifactController.candidates)',
  'GET /email/connectors (EmailController.listConnectors)',
  'GET /email/oauth/authorizations (EmailController.pendingOAuth)',
  'GET /email/oauth/providers (EmailController.oauthProviders)',
  'GET /email/smtp/connection (SmtpImapController.getConnection)',
  'GET /events/stream (EventsController.stream)',
  'GET /help/status (HelpController.status)',
  'GET /landed-cost/:entityType/:entityId (LandedCostController.getLandedCostSummary)',
  'GET /legal-documents/acceptance (LegalDocumentsController.checkAcceptance)',
  'GET /legal-documents/acceptance/history (LegalDocumentsController.getAcceptanceHistory)',
  'GET /legal-documents/versions/:docType (LegalDocumentsController.getVersions)',
  'GET /oauth/authorize/request (McpOAuthController.describe)',
  'GET /oauth/connections (McpOAuthController.list)',
  'GET /tenants/me (TenantsController.getMyTenant)',
  'PATCH /tenants/me (TenantsController.updateMyTenant)',
  'PATCH /users/me/profile (UsersController.updateMyProfile)',
  'POST /ai/suggest (AiController.suggest)',
  'POST /api/v1/documents/artifacts/:kind/:id/confirm (PublicDocumentArtifactsController.confirm)',
  'POST /api/v1/documents/artifacts/:kind/:id/prepare (PublicDocumentArtifactsController.prepare)',
  'POST /api/v1/documents/artifacts/:kind/:id/unpublish (PublicDocumentArtifactsController.unpublish)',
  'POST /api/v1/inventory/actions/:actionId/confirm (PublicInventoryActionsController.confirm)',
  'POST /api/v1/inventory/actions/prepare (PublicInventoryActionsController.prepare)',
  'POST /api/v1/tokens (ApiTokensController.create)',
  'POST /api/v1/tokens/:id/rotate (ApiTokensController.rotate)',
  'POST /attachments (AttachmentsController.registerAttachment)',
  'POST /attachments/upload (AttachmentsController.uploadBinary)',
  'POST /documents/artifacts/:kind/:id/confirm (DocumentArtifactController.confirm)',
  'POST /documents/artifacts/:kind/:id/prepare (DocumentArtifactController.prepare)',
  'POST /documents/artifacts/:kind/:id/unpublish (DocumentArtifactController.unpublish)',
  'POST /email/connectors/:connectorId/grants (EmailController.setConnectorGrant)',
  'POST /email/connectors/:connectorId/history (EmailController.requestHistorySync)',
  'POST /email/connectors/:connectorId/revocation-ack (EmailController.acknowledgeProviderRevocation)',
  'POST /email/oauth/callback/:provider (EmailController.completeOAuth)',
  'POST /email/oauth/initiate (EmailController.initiateOAuth)',
  'POST /email/smtp/connection (SmtpImapController.configureConnection)',
  'POST /email/smtp/test (SmtpImapController.testConnection)',
  'POST /help/ask (HelpController.ask)',
  'POST /help/entity-summary (HelpController.entitySummary)',
  'POST /legal-documents/accept (LegalDocumentsController.recordAcceptance)',
  'POST /oauth/authorize/decision (McpOAuthController.decide)',
];

describe('P-18 public API route allowlist', () => {
  let routes: RouteInfo[];
  beforeAll(() => {
    routes = collectRoutes();
  }, 120_000);

  it('discovers the controller routes (sanity: the walk is not silently empty)', () => {
    expect(routes.length).toBeGreaterThan(500);
    expect(routes.some((r) => r.authenticated)).toBe(true);
  });

  it('exposes exactly the allowlisted routes without an authentication guard', () => {
    const publicRoutes = routes
      .filter((r) => !r.authenticated)
      .map((r) => r.key)
      .sort();
    expect(publicRoutes).toEqual([...PUBLIC_ROUTES_ALLOWLIST].sort());
  });

  it('keeps every other AuthGuard route behind a declared permission, except the allowlisted ones', () => {
    const open = routes
      .filter((r) => r.staffAuth && !r.permissionChecked)
      .map((r) => r.key)
      .sort();
    expect(open).toEqual([...STAFF_AUTH_WITHOUT_PERMISSION_ALLOWLIST].sort());
  });
});
