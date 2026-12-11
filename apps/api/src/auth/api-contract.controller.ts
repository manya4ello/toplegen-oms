import { supplierResponsePaths } from '../public-api/supplier-response-contract';
import { tradeContractCreateFields, tradeContractPaths, tradeContractSchemas } from './direct-trade-contract-api-contract';
import { documentArtifactPaths, documentArtifactSchemas } from './document-artifact-api-contract';
import { meetingReportPaths, meetingReportSchemas } from './meeting-report-api-contract';
import { servicePrincipalReadPaths } from './service-principal-read-api-contract';
import { Controller, Get } from '@nestjs/common';
import { inventoryAgentPaths } from './inventory-agent-api-contract';
import { SALES_ORDER_NOTES_MAX_LENGTH } from '../sales-orders/sales-order-notes';
import { customerPoApiPaths } from './customer-po-api-contract';
import { participantApiPaths } from './participant-api-contract';
import { inboxExtractionActionPaths, inboxExtractionActionSchemas } from './inbox-extraction-actions-api-contract';

const jsonContent = (schema: unknown, examples?: unknown) => ({
  'application/json': {
    schema,
    ...(examples ? { examples } : {}),
  },
});

const jsonResponse = (
  description: string,
  schema: unknown,
  examples?: unknown,
) => ({
  description,
  content: jsonContent(schema, examples),
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

@Controller('api/v1')
export class ApiContractController {
  @Get('openapi.json')
  getOpenApiDocument() {
    return {
      openapi: '3.1.0',
      info: {
        title: 'Toplegen Public API',
        version: '1.0.0',
        description:
          'Per-user public API and MCP-backed agent surface for scripts and AI agents. Tenant user requests run as the bearer token owner and use the same tenant scope, RBAC, and audit model as the web app. Portal API requests run as the portal user and are scoped to that portal membership.',
      },
      security: [{ bearerAuth: [] }],
      paths: {
        '/api/v1/reference-data/currencies': {
          get: {
            operationId: 'listReferenceCurrencies',
            summary: 'Read the complete currency directory in code order',
            'x-required-permissions': ['dashboard.read'],
            responses: {
              '200': jsonResponse('Currency codes, names and symbols for the staff workspace', {
                type: 'object', additionalProperties: false, required: ['currencies'],
                properties: { currencies: { type: 'array', items: {
                  type: 'object', additionalProperties: false, required: ['code', 'name', 'symbol'],
                  properties: { code: { type: 'string' }, name: { type: 'string' }, symbol: { type: 'string' } },
                } } },
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        ...supplierResponsePaths(),
        ...servicePrincipalReadPaths(),
        ...meetingReportPaths(),
        ...tradeContractPaths(),
        ...inventoryAgentPaths(),
        ...participantApiPaths(),
        ...customerPoApiPaths(),
        ...inboxExtractionActionPaths(),
        ...documentArtifactPaths(),
        '/api/v1/inbox/{threadId}/messages/{messageId}/extraction/review': {
          get: {
            operationId: 'getInboxExtractionReview',
            summary: 'Read durable reviewed email evidence',
            description: 'Tenant employee session/PAT/OAuth only; portal credentials are refused. Side-effect-free shared Inbox review under current tenant/mailbox and CRM authority, without ai.use or provider calls. Returns projected originals/state/proposals/history, generation-only counts, stable exclusive cursors and optional operation receipt. Current unavailable/legacy-ineligible generations still return retained generations and operation receipts. Unknown or repeated selectors are rejected. not_observed means the operation was not observed, never proven rollback. No raw baseline/revision JSON or withheld CRM labels/IDs/notes/counts.',
            'x-required-permissions': ['inbox.read', 'products.read'],
            'x-conditional-permissions': ['companies.read and current canonical CRM visibility for counterparty, company proposal, history and operation projections'],
            parameters: reviewParameters(true),
            responses: {
              '200': jsonResponse('Current or selected retained generation, or explicit unavailable/legacy evidence', ref('InboxExtractionReviewResponse')),
              '400': jsonResponse('EMAIL_REVIEW_INVALID_QUERY', ref('ApiError')),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '503': jsonResponse('EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE', ref('ApiError')),
            },
          },
          post: {
            operationId: 'updateInboxExtractionReview',
            summary: 'Save one revision-fenced email review command',
            description: 'Explicit manual command; MCP additionally requires confirmed:true. Appends durable actor/time/history/audit and may save a proposal, without canonical/business creation or paid extraction. Server owns actor, timestamps, original evidence, proposal IDs and audit. A caller-owned operation UUID binds one actor, review, target and normalized command in the same transaction. Exact replay returns the saved receipt under current authority; different payload/actor conflicts. This is not extraction Idempotency-Key semantics. After503 or unknown/lost acknowledgement retain the exact UUID/payload and read canonical GET with operationId. not_observed does not prove rollback. Never retry automatically; any deliberate replay uses the same operation UUID and payload. Reject/reopen/withdraw and unique-suggestion override require a reason; fact-only corrections may omit it. Company commands additionally require the saved sender metadata SHA256 and current companies.read/CRM visibility. Superseded generations are read-only except exact committed operation recovery.',
            'x-required-permissions': ['inbox.read', 'products.read', 'inbox.write'],
            'x-conditional-permissions': ['companies.read and current canonical CRM visibility for counterparty/company proposal commands; expectedSenderHash must match current saved sender metadata'],
            parameters: reviewParameters(false),
            requestBody: { required: true, content: jsonContent(ref('InboxExtractionReviewCommand')) },
            responses: {
              '201': jsonResponse('Projected saved review and committed operation receipt, including exact replay', ref('InboxExtractionReviewResponse')),
              '400': jsonResponse('EMAIL_REVIEW_INVALID_COMMAND; strict bounded union/precision/extra-field rejection', ref('ApiError')),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': jsonResponse('Source/generation/revision/reference/reason/operation identity conflict; read canonical GET', ref('ApiError')),
              '503': jsonResponse('Persistence outcome unavailable; operationId and acknowledgement:unknown retained, recover through GET', ref('ApiError')),
            },
          },
        },
        '/api/v1/inbox/{threadId}/messages/{messageId}/extraction': {
          get: {
            operationId: 'getInboxExtraction',
            summary: 'Read canonical email extraction proposals',
            description: 'Tenant employee session/PAT/OAuth only; portal credentials are refused. Reads the same saved extraction as Inbox under current tenant/mailbox authority. No paid AI work. Sender proposals require current companies.read and canonical visibility; denied projections contain no CRM identity or historical counts. Additive matching metadata may be absent on legacy results.',
            'x-required-permissions': ['inbox.read', 'products.read'],
            parameters: [pathParam('threadId', 'Inbox thread id'), pathParam('messageId', 'Incoming email message id')],
            responses: {
              '200': jsonResponse('Canonical extraction state and advisory results', ref('InboxExtractionResponse')),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
          post: {
            operationId: 'runInboxExtraction',
            summary: 'Explicitly run one advisory email extraction',
            description: 'Requires explicit user intent (MCP requires confirmed:true). May incur extraction/OCR AI cost; rerank:true permits one additional paid candidate-ranking request. Omitted rerank does not enable it. Unchanged completed POST reuses saved IDs with no provider calls, even with rerank:true. Whole-message refresh requires the observed generation and canonical source hash. Suggestions do not create, select or link business entities. POST is limited to 10 requests per 600000ms. No Idempotency-Key or exactly-once billing guarantee. On409 or unknown/lost acknowledgement read the canonical GET at this same path; do not replay POST or automatically start a paid refresh.',
            'x-required-permissions': ['inbox.write', 'ai.use', 'products.read'],
            parameters: [pathParam('threadId', 'Inbox thread id'), pathParam('messageId', 'Incoming email message id')],
            requestBody: { required: false, content: jsonContent(ref('InboxExtractionRequest')) },
            responses: {
              '201': jsonResponse('Canonical extraction state, including processing/reuse/disabled outcomes', ref('InboxExtractionResponse')),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': jsonResponse('Source/generation/attempt conflict; recover with canonical GET, never blind replay', ref('ApiError')),
              '429': jsonResponse('Extraction request throttle exceeded before dispatch', ref('ApiError')),
              '502': jsonResponse('Extraction provider failed; inspect canonical GET before another intentional attempt', ref('ApiError')),
              '503': jsonResponse('Extraction unavailable', ref('ApiError')),
            },
          },
        },
        '/api/v1/settings/email-extraction': {
          get: {
            operationId: 'getEmailExtractionPolicy',
            summary: 'Read the typed tenant email matching policy',
            description: 'Tenant employee credentials only. Returns the direct typed policy object and observed CAS hash; no paid work.',
            'x-required-permissions': ['settings.read'],
            responses: {
              '200': jsonResponse('Current policy (defaults when absent)', ref('EmailExtractionPolicy')),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '503': jsonResponse('EMAIL_EXTRACTION_POLICY_UNAVAILABLE; malformed persisted policy is not an empty blacklist', ref('ApiError')),
            },
          },
          patch: {
            operationId: 'updateEmailExtractionPolicy',
            summary: 'Replace the typed matching policy using the observed hash',
            description: 'Replaces the complete confidence threshold and literal pattern list under the same audited transaction/CAS as internal settings. No AI call or automatic rerun. Patterns normalize with NFC, trim, lower-case, NFC and deduplication; they are literal substrings, never regex. On409 EMAIL_EXTRACTION_POLICY_CONFLICT or lost/unknown acknowledgement, preserve the draft and read the canonical GET at this path; do not replay PATCH or overwrite blindly. No Idempotency-Key guarantee. Portal credentials are refused.',
            'x-required-permissions': ['settings.manage'],
            requestBody: { required: true, content: jsonContent(ref('EmailExtractionPolicyUpdateRequest')) },
            responses: {
              '200': jsonResponse('Committed normalized policy with new revision/hash', ref('EmailExtractionPolicy')),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '409': jsonResponse('EMAIL_EXTRACTION_POLICY_CONFLICT; reload before a new intentional save', ref('ApiError')),
              '503': jsonResponse('EMAIL_EXTRACTION_POLICY_UNAVAILABLE', ref('ApiError')),
            },
          },
        },
        '/api/v1/tokens': {
          get: {
            operationId: 'listApiTokens',
            summary: 'List personal API tokens',
            responses: {
              '200': jsonResponse('Token list', {
                type: 'array',
                items: ref('ApiToken'),
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
            },
          },
          post: {
            operationId: 'createApiToken',
            summary: 'Create a personal API token',
            requestBody: {
              required: true,
              content: jsonContent(ref('CreateApiTokenRequest'), {
                default: {
                  value: {
                    name: 'Claude desktop agent',
                    expiresInDays: 90,
                  },
                },
              }),
            },
            responses: {
              '200': jsonResponse(
                'Created token. Raw token is returned once.',
                ref('CreateApiTokenResponse'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/tokens/{id}': {
          delete: {
            operationId: 'revokeApiToken',
            summary: 'Revoke a personal API token',
            parameters: [pathParam('id', 'API token id')],
            responses: {
              '200': jsonResponse('Token revoked', ref('ApiToken')),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
        },
        '/api/v1/tokens/{id}/rotate': {
          post: {
            operationId: 'rotateApiToken',
            summary: 'Rotate a personal API token',
            parameters: [pathParam('id', 'API token id')],
            responses: {
              '200': jsonResponse(
                'Token rotated. New raw token is returned once.',
                ref('CreateApiTokenResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
        },
        '/portal/api/v1/tokens': {
          get: {
            operationId: 'listPortalApiTokens',
            summary: 'List portal API tokens for the current portal user',
            responses: {
              '200': jsonResponse('Portal token list', {
                type: 'object',
                properties: {
                  items: { type: 'array', items: ref('PortalApiToken') },
                },
                required: ['items'],
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
            },
          },
          post: {
            operationId: 'createPortalApiToken',
            summary: 'Create a portal API token',
            description:
              'Requires a portal session bearer. Existing portal API tokens cannot create, rotate, or revoke portal API tokens.',
            requestBody: {
              required: true,
              content: jsonContent(ref('CreatePortalApiTokenRequest'), {
                default: {
                  value: {
                    name: 'Claude portal agent',
                    expiresInDays: 90,
                  },
                },
              }),
            },
            responses: {
              '200': jsonResponse(
                'Created portal token. Raw token is returned once.',
                ref('CreatePortalApiTokenResponse'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/portal/api/v1/tokens/{id}': {
          delete: {
            operationId: 'revokePortalApiToken',
            summary: 'Revoke a portal API token',
            parameters: [pathParam('id', 'Portal API token id')],
            responses: {
              '200': jsonResponse('Portal token revoked', {
                type: 'object',
                properties: { ok: { type: 'boolean', const: true } },
                required: ['ok'],
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/portal/api/v1/tokens/{id}/rotate': {
          post: {
            operationId: 'rotatePortalApiToken',
            summary: 'Rotate a portal API token',
            parameters: [pathParam('id', 'Portal API token id')],
            responses: {
              '200': jsonResponse(
                'Portal token rotated. New raw token is returned once.',
                ref('CreatePortalApiTokenResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/portal/api/v1/me': {
          get: {
            operationId: 'portalGetMe',
            summary: 'Get the active portal user and supplier context',
            responses: {
              '200': jsonResponse('Portal principal', {
                type: 'object',
                additionalProperties: true,
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
            },
          },
        },
        '/portal/api/v1/orders': portalReadCollectionPath(
          'portalListOrders',
          'List orders visible to the portal user',
        ),
        '/portal/api/v1/orders/{id}': portalReadDetailPath(
          'portalGetOrder',
          'Get one order visible to the portal user',
        ),
        '/portal/api/v1/rfqs': {
          get: portalReadCollectionOperation(
            'portalListRfqs',
            'List RFQs visible to the portal user',
          ),
          post: {
            operationId: 'portalCreateRfq',
            summary: 'Create an RFQ as the portal user for their own company',
            parameters: [idempotencyHeader(true)],
            requestBody: {
              required: true,
              content: jsonContent(ref('PortalCreateRfqRequest'), {
                default: {
                  value: {
                    notes: 'Created from a portal AI agent',
                    lines: [
                      {
                        requestedText: 'DHP486 drill',
                        quantity: 2,
                        uomCode: 'pcs',
                      },
                    ],
                  },
                },
              }),
            },
            responses: {
              '200': jsonResponse('Portal RFQ created', {
                type: 'object',
                additionalProperties: true,
              }),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/portal/api/v1/shipments': portalReadCollectionPath(
          'portalListShipments',
          'List shipments visible to the portal user',
        ),
        '/portal/api/v1/shipments/{id}': portalReadDetailPath(
          'portalGetShipment',
          'Get one shipment visible to the portal user',
        ),
        '/portal/api/v1/balance': portalReadDetailPath(
          'portalGetBalance',
          'Get balance visible to the portal user',
        ),
        '/portal/api/v1/documents': portalReadCollectionPath(
          'portalListDocuments',
          'List documents visible to the portal user',
        ),
        '/portal/api/v1/quotations': portalReadCollectionPath(
          'portalListQuotations',
          'List quotations visible to the portal user',
        ),
        '/portal/api/v1/quotations/{id}': portalReadDetailPath(
          'portalGetQuotation',
          'Get one quotation visible to the portal user',
        ),
        '/portal/api/v1/quotations/{id}/accept': portalDecisionPath(
          'portalAcceptQuotation',
          'Accept a quotation and create the same sales-order outcome as the staff workflow',
        ),
        '/portal/api/v1/quotations/{id}/decline': portalDecisionPath(
          'portalDeclineQuotation',
          'Decline a quotation',
          { reason: { type: 'string', maxLength: 2000 } },
        ),
        '/portal/api/v1/quotations/{id}/discuss': portalDecisionPath(
          'portalDiscussQuotation',
          'Request a quotation discussion through controlled work',
          { message: { type: 'string', minLength: 1, maxLength: 5000 } },
          ['message'],
        ),
        '/api/v1/companies': {
          get: {
            operationId: 'listCompanies',
            summary: 'List companies visible to the current user',
            parameters: [
              queryParam('q', 'string', 'Search text'),
              queryParam('roles', 'string', 'Comma-separated company roles'),
              queryParam('limit', 'integer', 'Page size'),
              queryParam('offset', 'integer', 'Page offset'),
            ],
            responses: {
              '200': jsonResponse(
                'Paginated company list',
                ref('PaginatedCompanies'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
          post: operationalMutation(
            'createCompany',
            'Create a company with explicit user-authorized data',
            'PublicCreateCompanyRequest',
          ),
        },
        '/api/v1/companies/{id}': {
          get: {
            operationId: 'getCompany',
            summary: 'Get a company workspace',
            parameters: [pathParam('id', 'Company id')],
            responses: {
              '200': jsonResponse('Company workspace', {
                type: 'object',
                additionalProperties: true,
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
          patch: operationalMutation(
            'updateCompany',
            'Patch explicitly supplied company fields; omitted fields stay unchanged',
            'PublicUpdateCompanyRequest',
            [pathParam('id', 'Company id')],
          ),
        },
        '/api/v1/products': {
          get: {
            operationId: 'listProducts',
            summary: 'List products visible to the current user',
            parameters: [
              queryParam('q', 'string', 'Search text'),
              queryParam('limit', 'integer', 'Page size'),
              queryParam('offset', 'integer', 'Page offset'),
            ],
            responses: {
              '200': jsonResponse(
                'Paginated product list',
                ref('PaginatedProducts'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/products/{id}': {
          get: {
            operationId: 'getProduct',
            summary: 'Get a product workspace',
            parameters: [pathParam('id', 'Product id')],
            responses: {
              '200': jsonResponse('Product workspace', {
                type: 'object',
                additionalProperties: true,
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
        },
        '/api/v1/rfqs': {
          get: {
            operationId: 'listRfqs',
            summary: 'List RFQs visible to the current user',
            parameters: [
              queryParam('q', 'string', 'Search text'),
              queryParam('status', 'string', 'RFQ status'),
              queryParam('companyId', 'string', 'Requester company id'),
              queryParam('limit', 'integer', 'Page size'),
              queryParam('offset', 'integer', 'Page offset'),
            ],
            responses: {
              '200': jsonResponse('Paginated RFQ list', ref('PaginatedRfqs')),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
          post: {
            operationId: 'createRfq',
            summary: 'Create an RFQ directly through the REST API',
            description:
              'Direct REST mutation for scripts. Requires requesterCompanyId; AI agents should prefer /api/v1/actions/rfqs/prepare + confirm when the user named a company in free text.',
            parameters: [idempotencyHeader(true)],
            requestBody: {
              required: true,
              content: jsonContent(ref('PublicCreateRfqRequest'), {
                default: {
                  value: {
                    requesterCompanyId: 'aa000001-0000-0000-0000-000000000001',
                    requesterContactName: 'Irina Volkova',
                    lines: [
                      { requestedText: '10 pcs DHP486 drill', quantity: 10 },
                    ],
                    notes: 'Created by external integration',
                  },
                },
              }),
            },
            responses: {
              '200': jsonResponse(
                'RFQ workspace created or idempotent replay returned',
                ref('RfqWorkspace'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/rfqs/{id}': {
          get: {
            operationId: 'getRfq',
            summary: 'Get an RFQ workspace',
            parameters: [pathParam('id', 'RFQ id')],
            responses: {
              '200': jsonResponse('RFQ workspace', {
                type: 'object',
                additionalProperties: true,
              }),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
          patch: {
            operationId: 'updateRfq',
            summary: 'Update RFQ assignment and planning fields',
            parameters: [pathParam('id', 'RFQ id'), idempotencyHeader()],
            requestBody: {
              required: true,
              content: jsonContent(ref('UpdateRfqRequest')),
            },
            responses: {
              '200': jsonResponse(
                'RFQ workspace updated or idempotent replay returned',
                ref('RfqWorkspace'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/rfqs/{id}/status': {
          patch: {
            operationId: 'updateRfqStatus',
            summary: 'Update RFQ status',
            parameters: [pathParam('id', 'RFQ id'), idempotencyHeader()],
            requestBody: {
              required: true,
              content: jsonContent(ref('UpdateRfqStatusRequest')),
            },
            responses: {
              '200': jsonResponse(
                'RFQ workspace updated or idempotent replay returned',
                ref('RfqWorkspace'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/tasks': {
          ...operationalCollectionPath(
            'listMyTasks',
            'List controlled work for the connected user',
            [queryParam('includeCompleted', 'string', 'true or false')],
          ),
          post: operationalMutation(
            'createTask',
            'Create a task assigned to a person',
          ),
        },
        '/api/v1/tasks/{id}': {
          ...operationalDetailPath('getTask', 'Get one controlled task'),
          patch: operationalMutation(
            'updateTask',
            'Update a known task without AI identity impersonation fields',
            'PublicTaskUpdateRequest',
            [pathParam('id', 'Task id')],
          ),
        },
        '/api/v1/quotations': {
          ...operationalCollectionPath(
            'listQuotations',
            'List quotations visible to the connected user',
            operationalQueryParams(true),
          ),
          post: operationalMutation(
            'createQuotationWithExplicitPrices',
            'Create a quotation from explicit customer-facing prices without server estimation',
            'PublicCreateQuotationRequest',
          ),
        },
        '/api/v1/quotations/{id}': operationalDetailPath(
          'getQuotation',
          'Get one quotation workspace',
        ),
        '/api/v1/quotations/from-rfq/{rfqId}': {
          post: operationalMutation(
            'createQuotationFromAwardedRfq',
            'Create or return a draft quotation only when the RFQ has a complete awarded supplier pricing basis',
            undefined,
            [pathParam('rfqId', 'RFQ id')],
          ),
        },
        '/api/v1/quotations/{id}/request-approval': {
          post: operationalMutation(
            'requestQuotationApproval',
            'Request approval for an exact quotation revision and snapshot',
            'RequestQuotationApproval',
            [pathParam('id', 'Quotation id')],
          ),
        },
        '/api/v1/quotations/{id}/approve': {
          post: operationalMutation(
            'approveQuotation',
            'Approve an exact requested quotation revision',
            'DecideQuotationApproval',
            [pathParam('id', 'Quotation id')],
          ),
        },
        '/api/v1/quotations/{id}/reject-approval': {
          post: operationalMutation(
            'rejectQuotationApproval',
            'Reject an exact requested quotation revision',
            'DecideQuotationApproval',
            [pathParam('id', 'Quotation id')],
          ),
        },
        '/api/v1/sales-orders': operationalCollectionPath(
          'listSalesOrders',
          'List sales orders visible to the connected user',
          operationalQueryParams(true),
        ),
        '/api/v1/sales-orders/{id}': operationalDetailPath(
          'getSalesOrder',
          'Get one sales-order workspace',
        ),
        '/api/v1/sales-orders/{id}/notes': {
          patch: {
            operationId: 'updateSalesOrderNotes',
            summary: 'Replace or clear internal sales order notes',
            description: 'Read the staff workspace for the current order.notesUpdatedAt. Supply that value as expectedUpdatedAt. An empty notes string clears existing notes. Successful changes record the editor and previous text.',
            'x-required-permissions': ['sales_order.manage'],
            parameters: [pathParam('id', 'Sales order id'), idempotencyHeader(true)],
            requestBody: {
              required: true,
              content: jsonContent({
                type: 'object',
                additionalProperties: false,
                required: ['notes', 'expectedUpdatedAt'],
                properties: {
                  notes: { type: 'string', maxLength: SALES_ORDER_NOTES_MAX_LENGTH },
                  expectedUpdatedAt: { type: 'string', format: 'date-time' },
                },
              }),
            },
            responses: {
              '200': jsonResponse('Saved note and current order revision', {
                type: 'object',
                required: ['notes', 'updatedAt'],
                properties: {
                  notes: { type: 'string', maxLength: SALES_ORDER_NOTES_MAX_LENGTH },
                  updatedAt: { type: 'string', format: 'date-time' },
                  idempotentReplay: { type: 'boolean' },
                },
              }),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': jsonResponse('SALES_ORDER_CHANGED or a conflicting idempotency key', ref('ApiError')),
            },
          },
        },
        '/api/v1/sales-orders/{id}/status': {
          get: {
            operationId: 'getSalesOrderStatus',
            summary:
              'Where an order is: stage, what shipped, where it is, what it waits for, what is next, and how fresh the data is',
            parameters: [
              pathParam('id', 'Sales order id'),
              queryParam(
                'companyId',
                'string',
                'Answer 404 unless the order belongs to this company',
              ),
            ],
            responses: {
              '200': jsonResponse(
                'Order status without prices',
                ref('SalesOrderStatusView'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
        },
        '/api/v1/procurement/demand-groups/{demandGroupId}/eligible-suppliers':
          {
            get: {
              operationId: 'getEligibleDemandSuppliers',
              summary:
                'Read outstanding sales-order demand and its eligible suppliers',
              parameters: [
                pathParam('demandGroupId', 'Sales-order demand group id'),
              ],
              responses: {
                '200': jsonResponse(
                  'Authoritative outstanding demand and supplier eligibility',
                  ref('EligibleDemandSuppliersResult'),
                ),
                '401': { $ref: '#/components/responses/Unauthorized' },
                '403': { $ref: '#/components/responses/Forbidden' },
                '404': { $ref: '#/components/responses/NotFound' },
                '409': { $ref: '#/components/responses/Conflict' },
              },
            },
          },
        '/api/v1/procurement/demand-groups/{demandGroupId}/inquiries': {
          post: {
            operationId: 'createDemandSourcingInquiries',
            summary:
              'Create idempotent supplier inquiry drafts for sales-order demand',
            parameters: [
              pathParam('demandGroupId', 'Sales-order demand group id'),
              idempotencyHeader(true),
            ],
            requestBody: {
              required: true,
              content: jsonContent(ref('CreateDemandSourcingInquiriesRequest')),
            },
            responses: {
              '200': jsonResponse(
                'Created inquiry drafts or the original idempotent result',
                ref('CreateSourcingInquiriesResult'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/purchase-orders': operationalCollectionPath(
          'listPurchaseOrders',
          'List purchase orders visible to the connected user',
          operationalQueryParams(false, false),
        ),
        '/api/v1/purchase-orders/{id}': operationalDetailPath(
          'getPurchaseOrder',
          'Get one purchase-order workspace',
        ),
        '/api/v1/direct-trade-records': {
          ...operationalCollectionPath(
            'listDirectTradeRecords',
            'List direct and historical evidence-first trades',
            [
              queryParam(
                'q',
                'string',
                'Search record number, reference, party, tracking number, or document total',
              ),
              queryParam(
                'mode',
                'string',
                'historical_completed or direct_active',
              ),
              queryParam(
                'includeVoided',
                'boolean',
                'Include voided evidence records; false by default',
              ),
              queryParam(
                'sort',
                'string',
                'created_desc (default), created_asc, record_asc, record_desc, purchase_date_asc, purchase_date_desc, or supplier_asc',
              ),
              queryParam('limit', 'integer', 'Page size'),
              queryParam('offset', 'integer', 'Page offset'),
            ],
            ref('DirectTradeRecordPage'),
          ),
          post: {
            operationId: 'createDirectTradeRecord',
            summary:
              'Record a direct or historical trade without inventing sourcing events',
            parameters: [idempotencyHeader(true)],
            requestBody: {
              required: true,
              content: jsonContent(ref('CreateDirectTradeRecordRequest')),
            },
            responses: {
              '201': jsonResponse(
                'Created trade record',
                ref('DirectTradeRecord'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/direct-trade-records/{id}': {
          get: {
            operationId: 'getDirectTradeRecord',
            summary:
              'Get one direct or historical trade with carrier and tracking facts',
            parameters: [
              pathParam('id', 'Direct trade record id', 'uuid'),
            ],
            responses: {
              '200': jsonResponse(
                'Direct or historical trade',
                ref('DirectTradeRecord'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
            },
          },
        },
        '/api/v1/direct-trade-records/{id}/buyer-name': {
          patch: {
            operationId: 'correctDirectTradeBuyerName',
            summary:
              'Correct the free-text buyer on an unlinked Current trade awaiting follow-up. Requires staff purchase_order.write.',
            parameters: [
              pathParam('id', 'Direct trade record id', 'uuid'),
              idempotencyHeader(true),
            ],
            requestBody: {
              required: true,
              content: jsonContent(ref('CorrectDirectTradeBuyerNameRequest')),
            },
            responses: {
              '200': jsonResponse(
                'Corrected trade or the original idempotent result',
                ref('DirectTradeRecord'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/direct-trade-records/{id}/source-mail': {
          patch: {
            operationId: 'addDirectTradeSourceMail',
            'x-required-permissions': ['purchase_order.write'],
            summary: 'Attach one source email to an existing trade',
            parameters: [pathParam('id', 'Direct trade record id', 'uuid'), idempotencyHeader(true)],
            requestBody: { required: true, content: jsonContent(ref('UpdateDirectTradeSourceMail')) },
            responses: {
              '200': jsonResponse('Trade with the currently visible source email', ref('DirectTradeRecord')),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/direct-trade-records/{id}/void': {
          patch: {
            operationId: 'voidDirectTradeRecord',
            summary:
              'Void an incorrect direct trade while retaining its evidence and audit trail',
            parameters: [
              pathParam('id', 'Direct trade record id', 'uuid'),
              idempotencyHeader(true),
            ],
            requestBody: {
              required: true,
              content: jsonContent(ref('VoidDirectTradeRecordRequest')),
            },
            responses: {
              '200': jsonResponse(
                'Voided trade or the original idempotent result',
                ref('DirectTradeRecord'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/direct-trade-records/{id}/restore': {
          patch: {
            operationId: 'restoreDirectTradeRecord',
            summary:
              'Restore a mistakenly voided direct trade to the working list without creating a duplicate',
            parameters: [
              pathParam('id', 'Direct trade record id', 'uuid'),
              idempotencyHeader(true),
            ],
            requestBody: {
              required: true,
              content: jsonContent(ref('RestoreDirectTradeRecordRequest')),
            },
            responses: {
              '200': jsonResponse(
                'Restored trade, or the already-live record when it was not voided',
                ref('DirectTradeRecord'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '404': { $ref: '#/components/responses/NotFound' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
        '/api/v1/shipments': operationalCollectionPath(
          'listShipments',
          'List shipments visible to the connected user',
          [
            queryParam('q', 'string', 'Search text'),
            queryParam('direction', 'string', 'incoming or outgoing'),
            queryParam('companyId', 'string', 'Company id'),
            queryParam('limit', 'integer', 'Page size'),
            queryParam('offset', 'integer', 'Page offset'),
          ],
        ),
        '/api/v1/shipments/{id}': operationalDetailPath(
          'getShipment',
          'Get one shipment workspace',
        ),
        '/api/v1/balances': operationalCollectionPath(
          'getBalances',
          'Get receivable and payable operational balances',
          [
            queryParam('limit', 'integer', 'Page size'),
            queryParam('offset', 'integer', 'Page offset'),
          ],
        ),
        '/api/v1/management/dashboard': operationalDetailPath(
          'getManagementDashboard',
          'Get management dashboard widgets',
          false,
        ),
        '/api/v1/entities/resolve/company': {
          post: {
            operationId: 'resolveCompany',
            summary: 'Resolve a company by name, email, or tax id',
            requestBody: {
              required: true,
              content: jsonContent(ref('ResolveCompanyRequest'), {
                byName: { value: { name: 'Kestrel Technology' } },
                byTaxId: { value: { taxId: '515000000' } },
              }),
            },
            responses: {
              '200': jsonResponse(
                'Resolution status: exact, ambiguous, or not_found',
                ref('EntityResolutionResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/entities/resolve/phone': {
          post: {
            operationId: 'resolvePhone',
            summary:
              'Identify a company by phone number; a number on two companies identifies nobody',
            requestBody: {
              required: true,
              content: jsonContent(ref('ResolvePhoneRequest'), {
                international: { value: { phone: '+972 50 000 0000' } },
              }),
            },
            responses: {
              '200': jsonResponse(
                'Resolution status: exact, ambiguous, or not_found',
                ref('EntityResolutionResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/entities/resolve/contact': {
          post: {
            operationId: 'resolveContact',
            summary: 'Resolve a contact inside a company',
            requestBody: {
              required: true,
              content: jsonContent(ref('ResolveContactRequest')),
            },
            responses: {
              '200': jsonResponse(
                'Resolution status: exact, ambiguous, or not_found',
                ref('EntityResolutionResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/entities/resolve/product': {
          post: {
            operationId: 'resolveProduct',
            summary:
              'Resolve a product by query, sku, or manufacturer part number',
            requestBody: {
              required: true,
              content: jsonContent(ref('ResolveProductRequest')),
            },
            responses: {
              '200': jsonResponse(
                'Resolution status: exact, ambiguous, or not_found',
                ref('EntityResolutionResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/actions/rfqs/prepare': {
          post: {
            operationId: 'prepareCreateRfq',
            summary: 'Prepare an RFQ create action without side effects',
            requestBody: {
              required: true,
              content: jsonContent(ref('PrepareCreateRfqRequest'), {
                default: {
                  value: {
                    requesterCompanyName: 'Kestrel Technology',
                    lines: [
                      { requestedText: '10 pcs DHP486 drill', quantity: 10 },
                    ],
                    notes: 'Created from external AI prompt',
                  },
                },
              }),
            },
            responses: {
              '200': jsonResponse(
                'Prepared plan or clarification request',
                ref('PrepareCreateRfqResponse'),
              ),
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
            },
          },
        },
        '/api/v1/actions/rfqs/confirm': {
          post: {
            operationId: 'confirmCreateRfq',
            summary: 'Confirm and execute a prepared RFQ create action',
            parameters: [idempotencyHeader(true)],
            requestBody: {
              required: true,
              content: jsonContent(ref('ConfirmCreateRfqRequest')),
            },
            responses: {
              '200': jsonResponse(
                'RFQ created or idempotent replay returned',
                ref('ConfirmCreateRfqResponse'),
              ),
              '400': { $ref: '#/components/responses/BadRequest' },
              '401': { $ref: '#/components/responses/Unauthorized' },
              '403': { $ref: '#/components/responses/Forbidden' },
              '409': { $ref: '#/components/responses/Conflict' },
            },
          },
        },
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat:
              'tpl_pat tenant token, tpl_portal_pat portal token, or session bearer',
          },
        },
        schemas: schemas(),
        responses: errorResponses(),
      },
    };
  }
}

function pathParam(
  name: string,
  description: string,
  format?: 'uuid',
) {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: { type: 'string', ...(format ? { format } : {}) },
  };
}

function queryParam(
  name: string,
  type: 'string' | 'integer' | 'boolean',
  description: string,
) {
  return {
    name,
    in: 'query',
    required: false,
    description,
    schema: { type, ...(type === 'integer' ? { minimum: 0 } : {}) },
  };
}

function idempotencyHeader(required = false) {
  return {
    name: 'Idempotency-Key',
    in: 'header',
    required,
    description: `${required ? 'Required for this mutation. ' : 'Recommended for mutating request retries. '}Results are stored for 24 hours. Reusing the same key for a different method/path/body returns 409.`,
    schema: { type: 'string', maxLength: 160 },
  };
}

function portalReadCollectionPath(operationId: string, summary: string) {
  return {
    get: portalReadCollectionOperation(operationId, summary),
  };
}

function portalReadCollectionOperation(operationId: string, summary: string) {
  return {
    operationId,
    summary,
    responses: {
      '200': jsonResponse('Portal list response', {
        type: 'object',
        additionalProperties: true,
        properties: {
          items: { type: 'array', items: { type: 'object' } },
        },
      }),
      '401': { $ref: '#/components/responses/Unauthorized' },
    },
  };
}

function portalReadDetailPath(operationId: string, summary: string) {
  return {
    get: {
      operationId,
      summary,
      responses: {
        '200': jsonResponse('Portal detail response', {
          type: 'object',
          additionalProperties: true,
        }),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '404': { $ref: '#/components/responses/NotFound' },
      },
    },
  };
}

function portalDecisionPath(
  operationId: string,
  summary: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
) {
  return {
    post: {
      operationId,
      summary,
      parameters: [pathParam('id', 'Quotation id'), idempotencyHeader(true)],
      requestBody: {
        required: true,
        content: jsonContent({
          type: 'object',
          additionalProperties: false,
          properties: {
            ...properties,
            revision: {
              type: 'object',
              additionalProperties: false,
              required: ['revisionId', 'revisionNo', 'revisionSnapshotHash'],
              properties: {
                revisionId: { type: 'string', minLength: 1 },
                revisionNo: { type: 'integer', minimum: 1 },
                revisionSnapshotHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              },
            },
          },
          required: ['revision', ...required],
        }),
      },
      responses: {
        '200': jsonResponse('Portal quotation decision completed', {
          type: 'object',
          additionalProperties: true,
        }),
        '400': { $ref: '#/components/responses/BadRequest' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '404': { $ref: '#/components/responses/NotFound' },
        '409': { $ref: '#/components/responses/Conflict' },
      },
    },
  };
}

function operationalCollectionPath(
  operationId: string,
  summary: string,
  parameters: unknown[] = [],
  responseSchema: unknown = {
    type: 'object',
    additionalProperties: true,
  },
) {
  return {
    get: {
      operationId,
      summary,
      parameters,
      responses: {
        '200': jsonResponse('Operational response', responseSchema),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
      },
    },
  };
}

function operationalDetailPath(
  operationId: string,
  summary: string,
  includeId = true,
) {
  return {
    get: {
      operationId,
      summary,
      parameters: includeId ? [pathParam('id', 'Entity id')] : [],
      responses: {
        '200': jsonResponse('Operational workspace', {
          type: 'object',
          additionalProperties: true,
        }),
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        ...(includeId
          ? { '404': { $ref: '#/components/responses/NotFound' } }
          : {}),
      },
    },
  };
}

function operationalMutation(
  operationId: string,
  summary: string,
  schemaName?: string,
  parameters: unknown[] = [],
) {
  return {
    operationId,
    summary,
    parameters: [...parameters, idempotencyHeader(true)],
    ...(schemaName
      ? {
          requestBody: {
            required: true,
            content: jsonContent(ref(schemaName)),
          },
        }
      : {}),
    responses: {
      '200': jsonResponse('Mutation result or idempotent replay', {
        type: 'object',
        additionalProperties: true,
      }),
      '400': { $ref: '#/components/responses/BadRequest' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '403': { $ref: '#/components/responses/Forbidden' },
      '404': { $ref: '#/components/responses/NotFound' },
      '409': { $ref: '#/components/responses/Conflict' },
    },
  };
}

function operationalQueryParams(
  includeStatus: boolean,
  includeCompanyId = true,
) {
  return [
    queryParam('q', 'string', 'Search text'),
    ...(includeStatus
      ? [queryParam('status', 'string', 'Operational status')]
      : []),
    ...(includeCompanyId
      ? [queryParam('companyId', 'string', 'Company id')]
      : []),
    queryParam('limit', 'integer', 'Page size'),
    queryParam('offset', 'integer', 'Page offset'),
  ];
}

function companyMutationProperties() {
  return {
    legalName: { type: 'string' },
    displayName: { type: 'string' },
    countryCode: { type: 'string', maxLength: 3 },
    taxId: { type: 'string' },
    manager: { type: 'string' },
    city: { type: 'string' },
    notes: { type: 'string' },
    addresses: {
      type: 'array',
      description: 'Complete address list. On PATCH, omission preserves the list and an empty list clears it.',
      items: {
        type: 'object', additionalProperties: false,
        required: ['addressType', 'line1', 'city', 'countryCode'],
        properties: {
          addressType: { type: 'string', minLength: 1 }, line1: { type: 'string', minLength: 1 },
          line2: { type: 'string' }, city: { type: 'string', minLength: 1 },
          postalCode: { type: 'string' }, countryCode: { type: 'string', minLength: 1 },
        },
      },
    },
    roles: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', minLength: 1 },
    },
    isActive: { type: 'boolean' },
    creditLimit: { type: ['string', 'null'] },
    creditLimitCurrency: { type: ['string', 'null'] },
    defaultPaymentTerms: { type: ['string', 'null'] },
    defaultIncoterm: { type: ['string', 'null'] },
  };
}

function reviewParameters(selectors: boolean) {
  const paths = [pathParam('threadId', 'Inbox thread id'), pathParam('messageId', 'Incoming email message id')];
  if (!selectors) return paths;
  return [
    ...paths,
    ...['generation', 'beforeRevision', 'beforeGeneration', 'limit'].map((name) => ({
      name, in: 'query', required: false,
      description: name === 'limit' ? 'History and retained generation page size, default20/max100' : 'Nonnegative canonical decimal integer; before cursors are exclusive',
      schema: { type: 'integer', minimum: name === 'limit' ? 1 : 0, maximum: name === 'limit' ? 100 : 2147483646, ...(name === 'limit' ? { default: 20 } : {}) },
    })),
    { name: 'operationId', in: 'query', required: false, description: 'Exact caller-owned UUID for committed/not_observed operation recovery', schema: { type: 'string', format: 'uuid' } },
  ];
}

function reviewSchemas() {
  const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
  const nullable = (schema: unknown) => ({ anyOf: [schema, { type: 'null' }] });
  const array = (items: unknown, maxItems?: number) => ({ type: 'array', items, ...(maxItems === undefined ? {} : { maxItems }) });
  const string = (maxLength?: number) => ({ type: 'string', ...(maxLength === undefined ? {} : { maxLength }) });
  const text = (max: number) => nullable(string(max));
  const literal = (value: string) => ({ type: 'string', const: value });
  const enumeration = (...values: string[]) => ({ type: 'string', enum: values });
  const integer = { type: 'integer', minimum: 0 };
  const revision = { ...integer, maximum: 2147483646 };
  const uuid = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' };
  const operationId = { type: 'string', format: 'uuid' };
  const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
  const reason = { type: 'string', minLength: 1, maxLength: 1000, description: 'Trimmed nonempty reason' };
  const decimal = (scale: number) => nullable({ type: 'string', pattern: `^(?:0|[1-9]\\d{0,${17 - scale}})(?:\\.\\d{1,${scale}})?$`, description: `Exact nonnegative PostgreSQL Decimal(18,${scale}) string; null means unknown` });
  const facts = { sku: text(160), mpn: text(160), brand: text(160), description: text(1000), quantity: decimal(4), unit: text(40), unitPrice: decimal(6), currencyCode: nullable({ type: 'string', pattern: '^[A-Z]{3}$' }) };
  const productChoice = { oneOf: [
    object({ kind: literal('unresolved') }),
    object({ kind: literal('catalog'), productId: uuid, selection: enumeration('suggestion', 'manual') }),
    object({ kind: literal('proposal'), proposalId: uuid }),
  ] };
  const counterpartyChoice = { oneOf: [
    object({ kind: literal('unresolved') }),
    object({ kind: literal('company'), companyId: uuid, contactId: nullable(uuid), selection: enumeration('suggestion', 'manual') }),
    object({ kind: literal('proposal'), proposalId: uuid }),
  ] };
  const payload = { oneOf: [
    object({ kind: literal('product'), value: object({ name: { type: 'string', minLength: 1, maxLength: 500 }, sku: text(160), mpn: text(160), brand: text(160), description: text(1000), unit: text(40) }) }),
    object({ kind: literal('company'), value: object({ displayName: { type: 'string', minLength: 1, maxLength: 500 }, senderEmail: nullable({ type: 'string', format: 'email', maxLength: 254 }), senderDomain: text(253) }) }),
  ] };
  const base = { operationId, expectedGeneration: revision, expectedSourceHash: hash, expectedRevision: revision };
  const item = { ...base, command: literal('item'), itemId: uuid, expectedItemRevision: revision };
  const create = object({ ...base, command: literal('proposal'), action: literal('create'), itemId: nullable(uuid), expectedTargetRevision: revision, expectedSenderHash: hash, payload, reason }, [...Object.keys(base), 'command', 'action', 'itemId', 'expectedTargetRevision', 'payload']);
  const command = { oneOf: [
    object({ ...item, action: literal('accept'), facts: object(facts, []), productChoice, reason }, [...Object.keys(item), 'action', 'productChoice']),
    ...['reject', 'reopen'].map((action) => object({ ...item, action: literal(action), reason })),
    object({ ...base, command: literal('counterparty'), expectedCounterpartyRevision: revision, expectedSenderHash: hash, choice: counterpartyChoice, reason }, [...Object.keys(base), 'command', 'expectedCounterpartyRevision', 'expectedSenderHash', 'choice']),
    { ...create, allOf: [{ if: { properties: { payload: { properties: { kind: { const: 'product' } } } } }, then: { properties: { itemId: uuid } }, else: { properties: { itemId: { type: 'null' } } } }] },
    object({ ...base, command: literal('proposal'), action: literal('edit'), proposalId: uuid, expectedProposalRevision: revision, expectedTargetRevision: revision, expectedSenderHash: hash, payload, reason }, [...Object.keys(base), 'command', 'action', 'proposalId', 'expectedProposalRevision', 'expectedTargetRevision', 'payload']),
    object({ ...base, command: literal('proposal'), action: literal('withdraw'), proposalId: uuid, expectedProposalRevision: revision, expectedTargetRevision: revision, expectedSenderHash: hash, reason }, [...Object.keys(base), 'command', 'action', 'proposalId', 'expectedProposalRevision', 'expectedTargetRevision', 'reason']),
  ] };
  const unavailableChoice = object({ kind: literal('unavailable'), reason: string() });
  const productProjection = { oneOf: [
    productChoice.oneOf[0], productChoice.oneOf[2], unavailableChoice,
    object({ kind: literal('catalog'), productId: uuid, selection: enumeration('suggestion', 'manual'), product: object({ id: uuid, defaultName: string(), internalCode: nullable(string()) }) }),
  ] };
  const companyProjection = { oneOf: [
    counterpartyChoice.oneOf[0], counterpartyChoice.oneOf[2],
    object({ kind: literal('company'), companyId: uuid, contactId: nullable(uuid), selection: enumeration('suggestion', 'manual'), company: object({ id: uuid, displayName: string() }), contact: nullable(object({ id: uuid, fullName: string() })) }),
  ] };
  const withheldState = object({ status: literal('withheld'), reason: literal('current_company_access_required') });
  const withheldReceipt = object({ status: literal('withheld') });
  const itemState = object({ itemId: uuid, revision: integer, disposition: enumeration('unreviewed', 'confirmed', 'corrected', 'rejected'), facts: object(facts), productChoice: productProjection, reason: text(1000) });
  const counterparty = { oneOf: [withheldState, object({ revision: integer, choice: companyProjection, reason: text(1000) })] };
  const proposal = object({ id: uuid, kind: enumeration('product', 'company'), itemId: nullable(uuid), revision: integer, status: enumeration('proposed', 'withdrawn'), payload });
  const proposalHistory = object({ ...proposal.properties, reason: text(1000) });
  const revisionValue = { oneOf: [itemState, counterparty, proposalHistory, object({ status: literal('absent') })] };
  const history = object({ revision: integer, operationId, actorId: uuid, actorPrincipalType: enumeration('human', 'ai'), createdAt: { type: 'string', format: 'date-time' }, target: { oneOf: [object({ kind: literal('item'), itemId: uuid }), object({ kind: literal('counterparty') }), object({ kind: literal('proposal'), proposalId: uuid })] }, before: revisionValue, after: revisionValue, changedCategories: array(enumeration('fact_fields', 'product_override', 'counterparty', 'product_proposal', 'company_proposal', 'disposition')) });
  const operation = nullable({ oneOf: [
    object({ operationId, status: literal('not_observed') }),
    object({ operationId, status: literal('committed'), generation: integer, historical: { type: 'boolean' }, receipt: { oneOf: [history, withheldReceipt] } }),
  ] });
  const generationPage = {
    generations: array(object({ generation: integer, revision: integer, completedAt: nullable({ type: 'string', format: 'date-time' }), sourceSchemaVersion: nullable(integer), historical: { type: 'boolean' } }), 100),
    nextGenerationCursor: nullable(integer),
  };
  const rate = nullable({ type: 'number', minimum: 0, maximum: 1 });
  const qualityProperties = { generation: integer, extracted: integer, unreviewed: integer, confirmed: integer, corrected: integer, rejected: integer, reviewed: integer, accepted: integer, factFieldCorrections: integer, productOverrides: integer, catalogResolutions: integer, productProposals: integer, coverage: rate, unchangedConfirmationRate: rate, correctionRate: rate, rejectionRate: rate, acceptedMentionRate: rate, evidence: enumeration('saved_generation_decisions', 'legacy_unknown'), counterpartyInterventions: integer };
  const segment = object({ start: integer, end: integer, kind: enumeration('literal', 'formula', 'scaffold'), page: integer, sheet: string(1000), row: integer, cell: string(40), valueType: string(80) }, ['start', 'end', 'kind']);
  const evidence = object({ sourceId: string(100), windowId: string(120), quote: { type: 'string', minLength: 1, maxLength: 2000 }, start: integer, end: integer, segments: array(segment, 2000), basis: literal('ocr_transcription') }, ['sourceId', 'windowId', 'quote', 'start', 'end', 'segments']);
  const usage = object({ status: enumeration('known', 'partial', 'unknown'), inputTokens: nullable(integer), outputTokens: nullable(integer) });
  const sourceEntry = object({ sourceId: string(100), kind: enumeration('body', 'attachment'), fileName: string(160), outcome: enumeration('included', 'empty', 'pending', 'failed', 'quarantined', 'missing', 'unsupported', 'needs_ocr', 'resource_limit'), reason: string(160), method: text(160), version: text(160), byteHash: nullable(hash), textHash: nullable(hash), nativeCharCount: integer, includedCharCount: integer, truncatedCharCount: integer, nativeCoverage: enumeration('complete', 'partial', 'unknown'), coverageReasons: array(string(160), 64), basis: literal('ocr_transcription'), visualCoverage: literal('unknown'), ocr: object({ provider: text(160), model: text(255), responseId: text(1000), usage, status: enumeration('succeeded', 'needs_manual', 'failed'), failureCode: string(160), transcriptHash: nullable(hash) }, ['provider', 'model', 'responseId', 'usage', 'status', 'transcriptHash']), windows: array(object({ windowId: string(120), start: integer, end: integer, segments: array(segment, 12000) }), 12000) }, ['sourceId', 'kind', 'outcome', 'method', 'version', 'byteHash', 'textHash', 'nativeCharCount', 'includedCharCount', 'truncatedCharCount', 'windows']);
  const policy = nullable(object({ revision: integer, policyHash: hash, patternsHash: hash, confidenceThreshold: { type: 'number', minimum: 0, maximum: 1 } }));
  const matching = nullable({ oneOf: [
    object({ schemaVersion: { const: 1 }, outcome: literal('unknown'), reason: enumeration('policy_unavailable', 'matching_deadline') }),
    object({ schemaVersion: { const: 1 }, outcome: enumeration('evaluated', 'unknown', 'suppressed'), method: nullable(enumeration('exact', 'fuzzy')), coverage: enumeration('complete_exact', 'bounded_token_search', 'incomplete', 'none'), reason: text(160), retrievedRows: integer, truncated: { type: 'boolean' }, matchConfidence: nullable({ type: 'number', minimum: 0, maximum: 1 }), policyRevision: integer, policyHash: hash, confidenceThreshold: { type: 'number', minimum: 0, maximum: 1 }, patternsHash: hash }),
  ] });
  const originalItem = object({ ...facts, id: uuid, ordinal: integer, rawText: string(500), confidence: { type: 'string', pattern: '^(?:0(?:\\.\\d{1,4})?|1(?:\\.0{1,4})?)$' }, matchStatus: enumeration('matched', 'ambiguous', 'not_found'), sourceEvidence: nullable(evidence), matchedProduct: nullable(object({ id: uuid, defaultName: string() })), candidates: array(object({ id: uuid, defaultName: string(), internalCode: nullable(string()), score: { type: 'number' }, matchedBy: array(string()), matchKind: enumeration('exact', 'fuzzy'), matchConfidence: { type: 'number', minimum: 0, maximum: 1 } }), 5), matching });
  const original = object({ completedAt: nullable({ type: 'string', format: 'date-time' }), promptVersion: string(40), provider: object({ code: text(160), model: text(255), responseId: text(1000), inputTokens: nullable(integer), outputTokens: nullable(integer) }), inputCharCount: integer, inputTruncated: { type: 'boolean' }, items: array(originalItem, 40), sourceCoverage: object({ status: enumeration('complete', 'partial', 'unknown'), declaredAttachmentCount: nullable(integer), representedAttachmentCount: integer, unrepresentedAttachmentCount: nullable(integer), sources: array(sourceEntry, 11) }, ['status', 'sources']), matching: object({ policy, staleness: object({ status: enumeration('current', 'stale'), reasons: array(string()) }), sender: ref('InboxSenderProjection') }) });
  const common = { schemaVersion: { type: 'integer', const: 1 }, currentGeneration: integer, ...generationPage, operation };
  const full = object({ ...common, status: enumeration('saved', 'legacy'), reviewId: nullable(uuid), jobId: uuid, generation: integer, revision: integer, sourceHash: hash, originalSourceHash: hash, originalSnapshotHash: nullable(hash), counterpartyRevision: revision, sourceSchemaVersion: nullable(integer), historical: { type: 'boolean' }, eligibility: object({ canReview: { type: 'boolean' }, reason: nullable(string()), sourceFresh: { type: 'boolean' }, provenance: enumeration('known', 'legacy'), byteVerification: literal('on_command') }), original, state: object({ items: array(itemState, 40), counterparty }), proposals: array(proposal, 41), history: array(history, 100), nextHistoryCursor: nullable(integer), quality: object(qualityProperties, Object.keys(qualityProperties).filter((key) => key !== 'counterpartyInterventions')) });
  const unavailable = object({ ...common, status: enumeration('unavailable', 'legacy'), eligibility: object({ canReview: { type: 'boolean', const: false }, reason: enumeration('completed_original_required', 'legacy_source_unidentifiable_refresh_required') }) });
  return {
    InboxExtractionReviewCommand: command,
    InboxExtractionReviewFacts: object(facts),
    InboxExtractionReviewResponse: { oneOf: [full, unavailable] },
    InboxExtractionReviewOperation: operation,
    InboxExtractionReviewHistoryEntry: history,
    InboxExtractionReviewProposal: proposal,
  };
}

function schemas() {
  return {
    ...reviewSchemas(),
    ...inboxExtractionActionSchemas(),
    ...meetingReportSchemas(),
    ...tradeContractSchemas(),
    ...documentArtifactSchemas(),
    InboxExtractionRequest: {
      oneOf: [
        { type: 'object', additionalProperties: false, properties: { rerank: { type: 'boolean' } } },
        { type: 'object', additionalProperties: false,
          properties: {
            mode: { type: 'string', const: 'refresh_sources' },
            expectedGeneration: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            expectedSourceHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            rerank: { type: 'boolean' },
          }, required: ['mode', 'expectedGeneration', 'expectedSourceHash'] },
      ],
    },
    EmailExtractionPolicyUpdateRequest: {
      type: 'object', additionalProperties: false,
      properties: {
        expectedPolicyHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        confidenceThreshold: { type: 'number', minimum: 0, maximum: 1 },
        falseSkuPatterns: { type: 'array', maxItems: 50,
          description: 'At most8000 combined Unicode code points after NFC/trim/lower/NFC. Each normalized literal must be nonempty and at most160 code points. Server normalization/deduplication remains authoritative; no regex.',
          items: { type: 'string', minLength: 1, description: '1–160 normalized Unicode code points; whitespace-only is invalid' } },
      }, required: ['expectedPolicyHash', 'confidenceThreshold', 'falseSkuPatterns'],
    },
    EmailExtractionPolicy: {
      type: 'object', additionalProperties: false,
      properties: {
        schemaVersion: { type: 'integer', const: 1 }, revision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        confidenceThreshold: { type: 'number', minimum: 0, maximum: 1 },
        falseSkuPatterns: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 160 } },
        policyHash: { type: 'string', pattern: '^[a-f0-9]{64}$' }, patternsHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      }, required: ['schemaVersion', 'revision', 'confidenceThreshold', 'falseSkuPatterns', 'policyHash', 'patternsHash'],
    },
    InboxProductCandidate: {
      type: 'object', description: 'Advisory canonical product; additive matchKind/confidence fields may be absent in older snapshots.',
      properties: {
        id: { type: 'string' }, internalCode: { type: ['string', 'null'] }, defaultName: { type: 'string' },
        manufacturerPartNumber: { type: ['string', 'null'] }, brandName: { type: ['string', 'null'] }, manufacturerName: { type: ['string', 'null'] },
        score: { type: 'number' }, matchedBy: { type: 'array', items: { type: 'string' } }, description: { type: ['string', 'null'] },
        matchKind: { type: 'string', enum: ['exact', 'fuzzy'] }, matchConfidence: { type: 'number', minimum: 0, maximum: 1 },
        retrievalSimilarity: { type: 'number' }, brandSimilarity: { type: ['number', 'null'] },
      }, required: ['id'],
    },
    InboxSenderProjection: {
      type: 'object', additionalProperties: false,
      description: 'Current-actor projection only. Denied/not-evaluated/unavailable states contain no candidates or CRM identity; no saved senderHash, historical scan count or saturation is exposed. Domain proposals identify no contact.',
      properties: {
        schemaVersion: { type: 'integer', const: 1 }, status: { type: 'string', enum: ['not_evaluated', 'unavailable', 'matched', 'ambiguous', 'not_found', 'unknown'] },
        reason: { type: ['string', 'null'] }, method: { type: ['string', 'null'], enum: ['exact', 'domain', null] },
        candidates: { type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, properties: {
          companyId: { type: 'string' }, companyDisplayName: { type: 'string' }, contactId: { type: ['string', 'null'] }, contactName: { type: ['string', 'null'] }, email: { type: ['string', 'null'] }, matchedBy: { type: 'array', items: { type: 'string', enum: ['contact_email', 'company_email', 'contact_domain', 'company_domain'] } },
        } } },
      }, required: ['schemaVersion', 'status', 'reason'],
    },
    InboxExtractionItem: {
      type: 'object',
      properties: {
        id: { type: 'string' }, ordinal: { type: 'integer' }, rawText: { type: 'string' }, sku: { type: ['string', 'null'] }, mpn: { type: ['string', 'null'] }, brand: { type: ['string', 'null'] }, description: { type: ['string', 'null'] },
        quantity: { type: ['number', 'null'] }, unit: { type: ['string', 'null'] }, unitPrice: { type: ['number', 'null'] }, currencyCode: { type: ['string', 'null'] },
        confidence: { type: 'number', description: 'Extracted fact confidence, separate from matching confidence and operator approval' },
        sourceEvidence: { type: ['object', 'null'], additionalProperties: true },
        matchStatus: { type: 'string', enum: ['matched', 'ambiguous', 'not_found'] }, matchedProductId: { type: ['string', 'null'] },
        matchCandidates: { type: 'array', items: ref('InboxProductCandidate') }, matchCandidatesTruncated: { type: 'boolean' },
        matching: { type: ['object', 'null'], description: 'Optional additive evaluated/unknown/suppressed, exact/fuzzy, bounded coverage, separate match confidence and applied policy hashes; no operator approval', additionalProperties: true },
        rerank: { type: ['object', 'null'], description: 'Optional additive rerank result. Usage may be known/partial/unknown and cost nullable; unknown is never zero.', additionalProperties: true },
      }, required: ['id', 'rawText', 'matchStatus'],
    },
    InboxExtractionResponse: {
      type: 'object',
      properties: {
        status: { type: 'string' }, extractionId: { type: 'string' }, generation: { type: 'integer', minimum: 0 }, currentSourceHash: { type: 'string' },
        sourceSchemaVersion: { type: ['integer', 'null'] }, sourceCoverage: { type: 'object', additionalProperties: true },
        inputTruncated: { type: 'boolean' }, promptVersion: { type: 'string' }, canRefreshSources: { type: 'boolean' }, canRefreshMatching: { type: 'boolean' },
        matching: { type: 'object', additionalProperties: false, description: 'Additive advisory metadata may be absent on legacy results. Source staleness and policy/matcher/sender staleness are separate.', properties: {
          schemaVersion: { type: 'integer', const: 1 }, matcherVersion: { type: ['string', 'null'] },
          policy: { type: ['object', 'null'], description: 'Applied version/hash/threshold/pattern hash only; never the private falseSkuPatterns list', additionalProperties: false, properties: { schemaVersion: { type: 'integer' }, revision: { type: 'integer' }, policyHash: { type: 'string' }, confidenceThreshold: { type: 'number' }, patternsHash: { type: 'string' } } },
          policyStatus: { type: 'string' }, staleness: { type: 'object', additionalProperties: true }, sender: ref('InboxSenderProjection'),
          rerank: { type: ['object', 'null'], description: 'Nullable cost and explicit known/partial/unknown usage; not a billing guarantee', additionalProperties: true },
        } },
        items: { type: 'array', items: ref('InboxExtractionItem') },
      }, required: ['status', 'items'],
    },
    ApiError: {
      type: 'object',
      additionalProperties: true,
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        details: { type: ['object', 'null'] },
        candidates: {
          type: 'array',
          items: ref('EntityResolutionCandidate'),
        },
        suggestedActions: {
          type: 'array',
          items: { type: 'string' },
        },
        confirmationRequired: { type: 'boolean' },
        requestId: { type: 'string' },
      },
      required: ['message'],
    },
    ApiToken: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        prefix: { type: 'string', example: 'tpl_pat_ab12cd34' },
        expiresAt: { type: 'string', format: 'date-time' },
        lastUsedAt: { type: ['string', 'null'], format: 'date-time' },
        revokedAt: { type: ['string', 'null'], format: 'date-time' },
        createdAt: { type: 'string', format: 'date-time' },
      },
      required: ['id', 'name', 'prefix', 'expiresAt', 'createdAt'],
    },
    PublicTaskUpdateRequest: {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      description:
        'Human task update fields. executorType/executorId/executorName are intentionally forbidden on the public/MCP surface.',
      properties: {
        assigneeId: { type: 'string' },
        status: {
          type: 'string',
          enum: ['open', 'in_progress', 'waiting', 'done', 'canceled'],
        },
        priority: { type: 'string', enum: ['low', 'normal', 'high'] },
        dueDate: { type: ['string', 'null'], format: 'date-time' },
        notes: { type: ['string', 'null'] },
        nextAction: { type: 'string' },
        waitingPartyType: {
          type: ['string', 'null'],
          enum: ['customer', 'supplier', 'internal', 'system', 'other', null],
        },
        waitingPartyId: { type: ['string', 'null'] },
        waitingPartyName: { type: ['string', 'null'] },
        waitingReason: { type: ['string', 'null'] },
        exceptionReason: { type: ['string', 'null'] },
        staleAt: { type: ['string', 'null'], format: 'date-time' },
      },
    },
    PublicCreateCompanyRequest: {
      type: 'object',
      additionalProperties: false,
      description:
        'Create a tenant company. Supply at least one name and at least one business role. The MCP tool adds an explicit confirmation gate before calling this endpoint.',
      properties: companyMutationProperties(),
      required: ['roles'],
      anyOf: [{ required: ['legalName'] }, { required: ['displayName'] }],
    },
    PublicUpdateCompanyRequest: {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      description:
        'Patch a tenant company. Only supplied fields change; omitted fields remain unchanged. The MCP tool adds an explicit confirmation gate before calling this endpoint.',
      properties: companyMutationProperties(),
    },
    PublicCreateQuotationRequest: {
      type: 'object',
      additionalProperties: false,
      description:
        'Explicitly priced customer quotation. Every structured line requires a positive unitPrice; document mode requires a positive totalAmount. The public API never estimates missing prices.',
      properties: {
        requesterCompanyName: { type: 'string', minLength: 1 },
        requesterCompanyId: { type: 'string' },
        linkedRfqId: { type: 'string', minLength: 1 },
        responsibleUser: { type: 'string' },
        currencyCode: {
          type: 'string',
          pattern: '^[A-Za-z]{3}$',
          example: 'EUR',
        },
        validUntil: { type: 'string', format: 'date' },
        notes: { type: 'string' },
        incoterm: { type: 'string' },
        paymentTerms: { type: 'string' },
        lines: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              requestedText: { type: 'string', minLength: 1 },
              quantity: { type: ['number', 'null'], exclusiveMinimum: 0, maximum: 1000000000, multipleOf: 0.000001, description: 'Unknown quantity remains pending on the draft. Enter it in the authorized quotation editor before issue.' },
              uom: { type: 'string' },
              productName: { type: ['string', 'null'] },
              unitPrice: { type: 'number', exclusiveMinimum: 0 },
            },
            required: ['requestedText', 'unitPrice'],
          },
        },
        totalAmount: { type: 'number', exclusiveMinimum: 0 },
      },
      required: ['requesterCompanyName', 'currencyCode'],
      anyOf: [{ required: ['lines'] }, { required: ['totalAmount'] }],
    },
    RequestQuotationApproval: {
      type: 'object',
      additionalProperties: false,
      properties: {
        revisionId: { type: 'string' },
        revisionNo: { type: 'integer', minimum: 1 },
        revisionSnapshotHash: { type: 'string' },
        reason: { type: 'string', maxLength: 2000 },
      },
      required: ['revisionId', 'revisionNo', 'revisionSnapshotHash'],
    },
    DecideQuotationApproval: {
      type: 'object',
      additionalProperties: false,
      properties: {
        revisionId: { type: 'string' },
        revisionNo: { type: 'integer', minimum: 1 },
        reason: { type: 'string', maxLength: 2000 },
      },
      required: ['revisionId', 'revisionNo'],
    },
    EligibleDemandSupplierCandidate: {
      type: 'object',
      additionalProperties: false,
      properties: {
        supplierCompanyId: { type: 'string', format: 'uuid' },
        supplierCompanyName: { type: 'string' },
        supplierProductCode: { type: ['string', 'null'] },
        preferred: { type: 'boolean' },
        criteria: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['SUPPLIER_PRODUCT_LINK', 'PREFERRED_LINK', 'CURRENT_PRICE'],
          },
        },
        moq: { type: ['number', 'null'] },
        qtyMultiple: { type: ['number', 'null'] },
        leadTimeDays: { type: ['number', 'null'] },
        lastKnownPrice: { type: ['number', 'null'] },
        currency: { type: ['string', 'null'] },
      },
      required: [
        'supplierCompanyId',
        'supplierCompanyName',
        'supplierProductCode',
        'preferred',
        'criteria',
        'moq',
        'qtyMultiple',
        'leadTimeDays',
        'lastKnownPrice',
        'currency',
      ],
    },
    EligibleDemandSupplierLine: {
      type: 'object',
      additionalProperties: false,
      properties: {
        demandItemId: { type: 'string', format: 'uuid' },
        productId: { type: ['string', 'null'], format: 'uuid' },
        requestedText: { type: 'string' },
        quantity: { type: 'number' },
        uom: { type: 'string' },
        dueDate: { type: ['string', 'null'], format: 'date-time' },
        blockers: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'PRODUCT_UNRESOLVED',
              'INVALID_DEMAND',
              'NO_ELIGIBLE_SUPPLIER',
            ],
          },
        },
        candidates: {
          type: 'array',
          items: ref('EligibleDemandSupplierCandidate'),
        },
      },
      required: [
        'demandItemId',
        'productId',
        'requestedText',
        'quantity',
        'uom',
        'dueDate',
        'blockers',
        'candidates',
      ],
    },
    EligibleDemandSuppliersResult: {
      type: 'object',
      additionalProperties: false,
      properties: {
        demandGroupId: { type: 'string', format: 'uuid' },
        demandGroupLabel: { type: 'string' },
        sourceSalesOrderId: { type: 'string', format: 'uuid' },
        sourceSalesOrderNo: { type: 'string' },
        readiness: { type: 'string', enum: ['ready', 'blocked'] },
        activeCycle: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: true,
              properties: {
                demandGroupId: { type: 'string', format: 'uuid' },
                inquiries: { type: 'array', items: { type: 'object' } },
              },
              required: ['demandGroupId', 'inquiries'],
            },
            { type: 'null' },
          ],
        },
        lines: {
          type: 'array',
          items: ref('EligibleDemandSupplierLine'),
        },
      },
      required: [
        'demandGroupId',
        'demandGroupLabel',
        'sourceSalesOrderId',
        'sourceSalesOrderNo',
        'readiness',
        'activeCycle',
        'lines',
      ],
    },
    CreateDemandSourcingInquiriesRequest: {
      type: 'object',
      additionalProperties: false,
      properties: {
        selections: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              supplierCompanyId: { type: 'string', format: 'uuid' },
              demandItemIds: {
                type: 'array',
                minItems: 1,
                uniqueItems: true,
                items: { type: 'string', format: 'uuid' },
              },
            },
            required: ['supplierCompanyId', 'demandItemIds'],
          },
        },
        responsibleUser: { type: 'string' },
        deadlineAt: { type: 'string', format: 'date-time' },
        notes: { type: 'string' },
      },
      required: ['selections'],
    },
    CreateSourcingInquiriesResult: {
      type: 'object',
      additionalProperties: false,
      properties: {
        operationId: { type: 'string', format: 'uuid' },
        demandGroupId: { type: 'string', format: 'uuid' },
        inquiries: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              inquiryId: { type: 'string', format: 'uuid' },
              inquiryNo: { type: 'string' },
              supplierCompanyId: { type: 'string', format: 'uuid' },
              linesCount: { type: 'integer', minimum: 1 },
              status: { type: 'string', const: 'draft' },
            },
            required: [
              'inquiryId',
              'inquiryNo',
              'supplierCompanyId',
              'linesCount',
              'status',
            ],
          },
        },
      },
      required: ['operationId', 'demandGroupId', 'inquiries'],
    },
    DirectTradeRecordLine: {
      type: 'object',
      additionalProperties: false,
      properties: {
        productId: { type: 'string', format: 'uuid' },
        description: { type: 'string', minLength: 1 },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        uom: { type: 'string', minLength: 1 },
        supplierSku: { type: 'string' },
        customerSku: { type: 'string' },
        purchaseUnitPrice: { type: 'number', minimum: 0 },
        saleUnitPrice: { type: 'number', minimum: 0 },
      },
      required: ['description', 'quantity', 'uom'],
    },
    DirectTradeRecordResponseLine: {
      type: 'object',
      additionalProperties: false,
      properties: {
        productId: { type: 'string', format: 'uuid' },
        description: { type: 'string', minLength: 1 },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        uom: { type: 'string', minLength: 1 },
        supplierSku: { type: 'string' },
        customerSku: { type: 'string' },
        purchaseUnitPrice: {
          type: ['number', 'null'], minimum: 0,
          description: 'Null when purchase cost is withheld by current pricing permissions.',
        },
        saleUnitPrice: { type: 'number', minimum: 0 },
      },
      required: ['description', 'quantity', 'uom'],
    },
    DirectTradeSourceMail: {
      oneOf: [
        { type: 'object', additionalProperties: false, required: ['kind'],
          anyOf: [{ required: ['threadId'] }, { required: ['messageId'] }], properties: {
            kind: { const: 'inbox' }, threadId: { type: 'string', format: 'uuid' }, messageId: { type: 'string', format: 'uuid' },
          } },
        { type: 'object', additionalProperties: false, required: ['kind', 'provider', 'mailbox', 'externalId'], properties: {
          kind: { const: 'provider' }, provider: { enum: ['gmail', 'microsoft', 'imap'] },
          mailbox: { type: 'string', maxLength: 254, description: 'Full mailbox email address with a dot-atom local part, such as orders+shipping@example.test.' },
          externalId: { type: 'string', maxLength: 512, description: 'Gmail 16 hex characters, Microsoft Graph message ID, or IMAP INBOX:UIDVALIDITY:UID (the full connector-qualified IMAP ID is also accepted).' },
        } },
      ],
    },
    UpdateDirectTradeSourceMail: {
      type: 'object', additionalProperties: false, required: ['sourceMail', 'expectedUpdatedAt'],
      properties: { sourceMail: ref('DirectTradeSourceMail'), expectedUpdatedAt: { type: 'string', format: 'date-time' } },
    },
    DirectTradeSourceMailView: {
      type: ['object', 'null'], description: 'Source email available to the current staff reader. Inbox links require current mailbox access.',
      properties: {
        kind: { enum: ['inbox', 'provider'] }, provider: { enum: ['gmail', 'microsoft', 'imap'] },
        mailbox: { type: 'string', maxLength: 254 }, externalId: { type: 'string' },
        threadId: { type: 'string', format: 'uuid' }, messageId: { type: 'string', format: 'uuid' }, inboxHref: { type: 'string' },
      },
    },
    CreateDirectTradeRecordRequest: {
      type: 'object',
      additionalProperties: false,
      anyOf: [
        { type: 'object', properties: { shipmentIds: { not: {} } }, additionalProperties: true },
        { type: 'object', required: ['contractId'], properties: { contractId: tradeContractCreateFields.contractId }, additionalProperties: true },
      ],
      properties: {
        ...tradeContractCreateFields,
        mode: {
          type: 'string',
          enum: ['historical_completed', 'direct_active'],
        },
        supplierCompanyId: { type: 'string', format: 'uuid' },
        supplierCompanyName: { type: 'string' },
        customerCompanyId: { type: 'string', format: 'uuid' },
        customerCompanyName: { type: 'string' },
        purchaseReference: { type: 'string' },
        purchaseDate: { type: 'string', format: 'date-time' },
        purchaseCurrencyCode: {
          type: 'string',
          minLength: 3,
          maxLength: 3,
        },
        purchaseGoodsAmount: { type: 'number', minimum: 0 },
        purchaseAdditionalCost: { type: 'number', minimum: 0 },
        purchaseTotalAmount: { type: 'number', minimum: 0 },
        saleReference: { type: 'string' },
        saleDate: { type: 'string', format: 'date-time' },
        saleCurrencyCode: { type: 'string', minLength: 3, maxLength: 3 },
        saleTotalAmount: { type: 'number', minimum: 0 },
        incoterm: { type: 'string' },
        carrierName: { type: 'string' },
        trackingRef: { type: 'string' },
        notes: { type: 'string' },
        sourceMail: ref('DirectTradeSourceMail'),
        sourceThreadId: { type: 'string', format: 'uuid', description: 'Legacy Toplegen Inbox thread UUID. Use either legacy UUID fields or sourceMail.' },
        sourceMessageId: { type: 'string', format: 'uuid' },
        sourceActivityId: { type: 'string', format: 'uuid' },
        lines: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: ref('DirectTradeRecordLine'),
        },
      },
      required: ['mode', 'purchaseCurrencyCode', 'lines'],
    },
    CorrectDirectTradeBuyerNameRequest: {
      type: 'object',
      additionalProperties: false,
      properties: {
        expectedUpdatedAt: { type: 'string', format: 'date-time' },
        customerCompanyName: { type: 'string', minLength: 1, maxLength: 300 },
        reason: { type: 'string', minLength: 5, maxLength: 1000 },
      },
      required: ['customerCompanyName', 'reason', 'expectedUpdatedAt'],
    },
    VoidDirectTradeRecordRequest: {
      type: 'object',
      additionalProperties: false,
      properties: {
        reason: {
          type: 'string',
          minLength: 5,
          maxLength: 1000,
          description:
            'Reason after leading and trailing whitespace is removed; at least 5 characters must remain.',
        },
      },
      required: ['reason'],
    },
    RestoreDirectTradeRecordRequest: {
      type: 'object',
      additionalProperties: false,
      properties: {
        reason: {
          type: 'string',
          minLength: 5,
          maxLength: 1000,
          description:
            'Reason after leading and trailing whitespace is removed; at least 5 characters must remain.',
        },
      },
      required: ['reason'],
    },
    DirectTradeRecord: {
      type: 'object',
      additionalProperties: true,
      properties: {
        contract: ref('TradeContract'),
        contractShipments: { type: 'array', items: ref('TradeContractShipment') },
        id: { type: 'string', format: 'uuid' },
        recordNo: { type: 'string' },
        mode: { type: 'string' },
        status: {
          type: 'string',
          enum: ['recorded', 'needs_follow_up', 'cancelled', 'voided'],
        },
        incomingPaymentStatus: {
          type: 'string', enum: ['unknown', 'recorded', 'partial', 'paid', 'excess'],
          description: 'Staff register with balances.read. Coverage uses recorded incoming payments in the sale currency.',
        },
        outgoingPaymentStatus: {
          type: 'string', enum: ['unknown', 'recorded', 'partial', 'paid', 'excess'],
          description: 'Staff register with balances.read and pricing.cost.read. Coverage uses recorded outgoing payments in the purchase currency.',
        },
        customerPayment: {
          type: 'object', description: 'Service-account projection. The reason is independent of whether the trade has internal payments.',
          properties: { status: { type: 'string', const: 'unknown' }, reason: { type: 'string', const: 'direct_trade_payment_not_disclosed' } },
          required: ['status', 'reason'],
        },
        supplierCompanyName: { type: 'string' },
        customerCompanyName: { type: ['string', 'null'] },
        updatedAt: { type: 'string', format: 'date-time' },
        customerCompanyId: { type: ['string', 'null'], format: 'uuid' },
        buyerNameHistory: {
          type: 'array', description: 'Buyer-name changes on detail reads for staff with purchase_order.read and purchase_order.write.',
          items: { type: 'object', additionalProperties: false, properties: {
            id: { type: 'string', format: 'uuid' }, createdAt: { type: 'string', format: 'date-time' },
            actorLogin: { type: ['string', 'null'] }, actorUserId: { type: ['string', 'null'], format: 'uuid' },
            before: { type: ['string', 'null'] }, after: { type: 'string' }, reason: { type: 'string' },
          }, required: ['id', 'createdAt', 'actorLogin', 'actorUserId', 'before', 'after', 'reason'] },
        },
        carrierName: { type: ['string', 'null'] },
        trackingRef: { type: ['string', 'null'] },
        voidedAt: { type: ['string', 'null'], format: 'date-time' },
        voidedByUserId: { type: ['string', 'null'], format: 'uuid' },
        voidedByName: { type: ['string', 'null'] },
        voidReason: { type: ['string', 'null'] },
        sourceMail: ref('DirectTradeSourceMailView'),
        lines: { type: 'array', items: ref('DirectTradeRecordResponseLine') },
      },
      required: [
        'id',
        'recordNo',
        'mode',
        'status',
        'supplierCompanyName',
        'customerCompanyName',
        'carrierName',
        'trackingRef',
        'voidedAt',
        'voidedByUserId',
        'voidedByName',
        'voidReason',
        'lines',
      ],
    },
    DirectTradeRecordPage: {
      type: 'object',
      additionalProperties: false,
      properties: {
        items: { type: 'array', items: ref('DirectTradeRecord') },
        total: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1 },
        offset: { type: 'integer', minimum: 0 },
        voidedTotal: {
          type: 'integer',
          minimum: 0,
          description:
            'Number of voided evidence records matching the same q and mode filters.',
        },
      },
      required: ['items', 'total', 'limit', 'offset', 'voidedTotal'],
    },
    CreateApiTokenRequest: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        expiresInDays: { type: 'integer', minimum: 1, maximum: 365 },
      },
      required: ['name'],
      additionalProperties: false,
    },
    CreateApiTokenResponse: {
      type: 'object',
      properties: {
        token: {
          type: 'string',
          description: 'Raw token. Returned only once.',
          example: 'tpl_pat_raw-value-shown-once',
        },
        item: ref('ApiToken'),
      },
      required: ['token', 'item'],
    },
    PortalApiToken: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        prefix: { type: 'string', example: 'tpl_portal_pat_ab12cd34' },
        expiresAt: { type: 'string', format: 'date-time' },
        lastUsedAt: { type: ['string', 'null'], format: 'date-time' },
        revokedAt: { type: ['string', 'null'], format: 'date-time' },
        createdAt: { type: 'string', format: 'date-time' },
      },
      required: ['id', 'name', 'prefix', 'expiresAt', 'createdAt'],
    },
    CreatePortalApiTokenRequest: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        expiresInDays: { type: 'integer', minimum: 1, maximum: 365 },
      },
      required: ['name'],
      additionalProperties: false,
    },
    CreatePortalApiTokenResponse: {
      type: 'object',
      properties: {
        token: {
          type: 'string',
          description: 'Raw portal token. Returned only once.',
          example: 'tpl_portal_pat_raw-value-shown-once',
        },
        item: ref('PortalApiToken'),
      },
      required: ['token', 'item'],
    },
    PaginationMeta: {
      type: 'object',
      properties: {
        total: { type: 'integer' },
        limit: { type: 'integer' },
        offset: { type: 'integer' },
      },
      required: ['total', 'limit', 'offset'],
    },
    CompanyListItem: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        displayName: { type: 'string' },
        legalName: { type: ['string', 'null'] },
        taxId: { type: ['string', 'null'] },
        roles: { type: 'array', items: { type: 'string' } },
      },
    },
    ProductListItem: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        defaultName: { type: 'string' },
        internalCode: { type: ['string', 'null'] },
        manufacturerPartNumber: { type: ['string', 'null'] },
        costPrice: {
          type: ['number', 'null'],
          description: 'Null unless the current user can see cost fields.',
        },
        costCurrencyCode: {
          type: ['string', 'null'],
          description: 'Null unless the current user can see cost fields.',
        },
      },
    },
    RfqListItem: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        rfqNo: { type: 'string' },
        status: { type: 'string' },
        requesterCompanyId: { type: ['string', 'null'] },
        requesterCompanyName: { type: 'string' },
        receivedAt: { type: 'string', format: 'date-time' },
        targetResponseAt: { type: ['string', 'null'], format: 'date-time' },
      },
    },
    PaginatedCompanies: paginated(ref('CompanyListItem')),
    PaginatedProducts: paginated(ref('ProductListItem')),
    PaginatedRfqs: paginated(ref('RfqListItem')),
    RfqLine: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string' },
        requestedText: { type: 'string' },
        productId: { type: ['string', 'null'] },
        productName: { type: ['string', 'null'] },
        quantity: { type: ['number', 'null'] },
        uom: { type: 'string' },
        targetPrice: { type: ['string', 'null'] },
        requestedDueDate: { type: ['string', 'null'] },
      },
    },
    RfqWorkspace: {
      type: 'object',
      properties: {
        rfq: {
          allOf: [
            ref('RfqListItem'),
            {
              type: 'object',
              additionalProperties: true,
              properties: {
                endCustomerCompanyId: { type: ['string', 'null'], format: 'uuid' },
                endCustomerCompanyName: { type: ['string', 'null'] },
                participantsVersion: { type: 'integer', minimum: 0 },
              },
            },
          ],
        },
        lines: { type: 'array', items: ref('RfqLine') },
        sourceThread: { type: ['object', 'null'], additionalProperties: true },
        linkedQuotations: { type: 'array', items: { type: 'object' } },
        timeline: { type: 'array', items: { type: 'object' } },
        idempotentReplay: { type: 'boolean' },
      },
      required: [
        'rfq',
        'lines',
        'sourceThread',
        'linkedQuotations',
        'timeline',
      ],
    },
    PublicCreateRfqRequest: {
      type: 'object',
      properties: {
        requesterCompanyId: {
          type: 'string',
          description:
            'Required for direct REST create. Use /api/v1/entities/resolve/company first when starting from a company name.',
        },
        requesterContactId: {
          type: 'string',
          description: 'Exact contact id inside requesterCompanyId.',
        },
        requesterContactName: { type: 'string' },
        requesterContactEmail: { type: 'string', format: 'email' },
        responsibleUser: { type: 'string' },
        targetResponseAt: { type: 'string', format: 'date-time' },
        notes: { type: 'string' },
        lines: {
          type: 'array',
          items: ref('RfqActionLineInput'),
          minItems: 1,
          maxItems: 100,
        },
      },
      required: ['requesterCompanyId', 'lines'],
      additionalProperties: false,
    },
    UpdateRfqRequest: {
      type: 'object',
      description: 'Display metadata only. Use participant-correction with a reason and exact company identity to change a linked requester or end customer.',
      properties: {
        dealerCompanyName: { type: ['string', 'null'] },
        endCustomerCompanyName: { type: ['string', 'null'] },
        incotermCode: { type: ['string', 'null'] },
        incotermPlace: { type: ['string', 'null'] },
        responsibleUser: { type: 'string' },
        assignedPurchaser: { type: 'string' },
        targetResponseAt: { type: 'string', format: 'date-time' },
        notes: { type: 'string' },
        nextAction: { type: 'string' },
      },
      additionalProperties: false,
    },
    UpdateRfqStatusRequest: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'new',
            'under_review',
            'sourcing',
            'in_progress',
            'response_received',
            'response_sent',
            'quoted',
            'waiting_customer',
            'converted',
            'lost',
            'closed',
            'cancelled',
            'unresolved',
          ],
        },
        notes: { type: 'string' },
      },
      required: ['status'],
      additionalProperties: false,
    },
    ResolveCompanyRequest: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        email: { type: 'string' },
        taxId: { type: 'string' },
      },
      additionalProperties: false,
    },
    ResolveContactRequest: {
      type: 'object',
      properties: {
        companyId: { type: 'string' },
        name: { type: 'string' },
        email: { type: 'string' },
      },
      required: ['companyId'],
      additionalProperties: false,
    },
    ResolveProductRequest: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        sku: { type: 'string' },
        manufacturerPartNo: { type: 'string' },
      },
      additionalProperties: false,
    },
    ResolvePhoneRequest: {
      type: 'object',
      properties: { phone: { type: 'string' } },
      required: ['phone'],
    },
    SalesOrderStatusView: {
      type: 'object',
      description:
        'A section the caller may not read has available=false; it is never an empty list that reads as nothing there.',
      properties: {
        order: { type: 'object', additionalProperties: true },
        stage: { type: 'object', additionalProperties: true },
        shipped: { type: 'object', additionalProperties: true },
        location: { type: 'object', additionalProperties: true },
        waitingFor: { type: 'object', additionalProperties: true },
        next: { type: 'object', additionalProperties: true },
        freshness: { type: 'object', additionalProperties: true },
      },
      required: ['order', 'stage', 'shipped', 'location', 'waitingFor', 'next', 'freshness'],
    },
    EntityResolutionCandidate: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        type: { type: 'string', enum: ['company', 'contact', 'product'] },
        label: { type: 'string' },
        secondaryLabel: { type: ['string', 'null'] },
        relevance: { type: 'integer', minimum: 0, maximum: 100 },
        reason: { type: 'string' },
        href: { type: ['string', 'null'] },
      },
      required: ['id', 'type', 'label', 'relevance', 'reason'],
    },
    EntityResolutionResponse: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['exact', 'ambiguous', 'not_found'] },
        code: {
          type: 'string',
          enum: [
            'COMPANY_RESOLVED',
            'COMPANY_NOT_FOUND',
            'CONTACT_RESOLVED',
            'CONTACT_NOT_FOUND',
            'PRODUCT_RESOLVED',
            'PRODUCT_NOT_FOUND',
            'PHONE_RESOLVED',
            'PHONE_NOT_FOUND',
            'PHONE_INVALID',
            'AMBIGUOUS_MATCH',
          ],
        },
        message: { type: 'string' },
        entityType: { type: 'string', enum: ['company', 'contact', 'product'] },
        query: { type: 'object', additionalProperties: true },
        resolved: {
          oneOf: [ref('EntityResolutionCandidate'), { type: 'null' }],
        },
        candidates: {
          type: 'array',
          items: ref('EntityResolutionCandidate'),
        },
        suggestedActions: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'status',
        'code',
        'message',
        'entityType',
        'query',
        'resolved',
        'candidates',
        'suggestedActions',
      ],
    },
    RfqActionLineInput: {
      type: 'object',
      properties: {
        requestedText: { type: 'string' },
        quantity: { type: ['number', 'null'], exclusiveMinimum: 0, maximum: 1000000000, multipleOf: 0.0001 },
        uom: { type: 'string', default: 'pcs' },
        targetPrice: { type: ['string', 'number', 'null'] },
      },
      required: ['requestedText'],
      additionalProperties: false,
    },
    PortalCreateRfqRequest: {
      type: 'object',
      properties: {
        desiredDate: { type: 'string', format: 'date' },
        notes: { type: 'string' },
        lines: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            properties: {
              requestedText: { type: 'string' },
              quantity: { type: ['number', 'null'], exclusiveMinimum: 0, maximum: 1000000000, multipleOf: 0.0001 },
              uomCode: { type: 'string', default: 'pcs' },
            },
            required: ['requestedText'],
            additionalProperties: false,
          },
        },
      },
      required: ['lines'],
      additionalProperties: false,
    },
    PrepareCreateRfqRequest: {
      type: 'object',
      properties: {
        requesterCompanyId: { type: 'string' },
        requesterCompanyName: { type: 'string' },
        requesterContactId: { type: 'string' },
        requesterContactName: { type: 'string' },
        requesterContactEmail: { type: 'string' },
        responsibleUserId: { type: 'string' },
        responsibleRoleCode: { type: 'string' },
        responsibleUser: { type: 'string' },
        nextAction: { type: 'string' },
        targetResponseAt: { type: 'string', format: 'date-time' },
        notes: { type: 'string' },
        lines: {
          type: 'array',
          items: ref('RfqActionLineInput'),
          minItems: 1,
          maxItems: 100,
        },
      },
      required: ['lines'],
      additionalProperties: false,
    },
    PreparedRfqPlan: {
      type: 'object',
      properties: {
        action: { type: 'string', const: 'rfq.create' },
        requesterCompanyId: { type: 'string' },
        requesterCompanyName: { type: 'string' },
        requesterContactId: { type: 'string' },
        requesterContactName: { type: 'string' },
        requesterContactEmail: { type: 'string', format: 'email' },
        responsibleUserId: { type: 'string' },
        responsibleRoleCode: { type: 'string' },
        responsibleUser: { type: 'string' },
        nextAction: { type: 'string' },
        targetResponseAt: { type: 'string', format: 'date-time' },
        notes: { type: 'string' },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              requestedText: { type: 'string' },
              productId: { type: 'string' },
              quantity: { type: ['number', 'null'] },
              uom: { type: 'string' },
              targetPrice: { type: 'string' },
              requestedDueDate: { type: 'string', format: 'date' },
            },
            required: ['requestedText', 'quantity', 'uom'],
            additionalProperties: false,
          },
        },
        effects: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'action',
        'requesterCompanyId',
        'requesterCompanyName',
        'responsibleUserId',
        'responsibleRoleCode',
        'nextAction',
        'lines',
        'effects',
      ],
    },
    PrepareCreateRfqResponse: {
      type: 'object',
      properties: {
        action: { type: 'string', const: 'rfq.create' },
        status: {
          type: 'string',
          enum: ['needs_clarification', 'needs_confirmation'],
        },
        code: {
          type: 'string',
          enum: [
            'VALIDATION_ERROR',
            'COMPANY_NOT_FOUND',
            'AMBIGUOUS_MATCH',
            'CONTACT_NOT_FOUND',
            'AMBIGUOUS_CONTACT',
            'NEEDS_CONFIRMATION',
          ],
        },
        message: { type: 'string' },
        confirmationRequired: { type: 'boolean' },
        resolved: { type: ['object', 'null'], additionalProperties: true },
        candidates: { type: 'array', items: ref('EntityResolutionCandidate') },
        suggestedActions: { type: 'array', items: { type: 'string' } },
        plan: {
          oneOf: [ref('PreparedRfqPlan'), { type: 'null' }],
        },
        confirmEndpoint: {
          type: 'string',
          const: '/api/v1/actions/rfqs/confirm',
        },
      },
      required: [
        'action',
        'status',
        'code',
        'message',
        'confirmationRequired',
        'resolved',
        'candidates',
        'suggestedActions',
        'plan',
        'confirmEndpoint',
      ],
    },
    ConfirmCreateRfqRequest: {
      allOf: [
        ref('PrepareCreateRfqRequest'),
        {
          type: 'object',
          properties: {
            confirmed: { type: 'boolean', const: true },
          },
          required: ['confirmed'],
        },
      ],
    },
    ConfirmCreateRfqResponse: {
      type: 'object',
      properties: {
        status: { type: 'string', const: 'created' },
        item: ref('RfqListItem'),
        workspace: { type: 'object', additionalProperties: true },
        idempotentReplay: { type: 'boolean' },
      },
      required: ['status', 'item', 'workspace'],
    },
  };
}

function paginated(itemSchema: unknown) {
  return {
    type: 'object',
    properties: {
      items: { type: 'array', items: itemSchema },
      total: { type: 'integer' },
      limit: { type: 'integer' },
      offset: { type: 'integer' },
    },
    required: ['items', 'total', 'limit', 'offset'],
  };
}

function errorResponses() {
  return {
    BadRequest: errorResponse('Invalid request'),
    Unauthorized: errorResponse(
      'Missing, invalid, revoked, expired token, or inactive user',
    ),
    Forbidden: errorResponse(
      'Authenticated user lacks permission or token action is not allowed',
    ),
    Conflict: errorResponse(
      'Action cannot be confirmed because clarification is still required or the idempotency key conflicts with another request',
    ),
    NotFound: errorResponse('Entity not found'),
  };
}

function errorResponse(description: string) {
  return {
    description,
    content: jsonContent(ref('ApiError')),
  };
}

