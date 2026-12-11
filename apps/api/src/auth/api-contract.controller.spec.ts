import { ApiContractController } from './api-contract.controller';
import { inboxExtractionActionResponseSchema, inboxExtractionActionErrorSchema } from './inbox-extraction-actions-api-contract';
import { fromJSONSchema } from 'zod';
import type { AuthUser } from './auth.types';
import { withDirectTradeCostVisibility } from '../procurement/direct-trade-cost-visibility';

describe('durable review OpenAPI contract', () => {
  it('documents the shared strict review operations and exact-operation recovery', () => {
    const doc = new ApiContractController().getOpenApiDocument() as any;
    const review = doc.paths['/api/v1/inbox/{threadId}/messages/{messageId}/extraction/review'];
    expect(review).toBeDefined();
    expect(review.get['x-required-permissions']).toEqual(['inbox.read', 'products.read']);
    expect(review.post['x-required-permissions']).toEqual(['inbox.read', 'products.read', 'inbox.write']);
    expect(review.post.description).toMatch(/same operation UUID and payload/i);
    expect(review.post.parameters.some((p: { name: string }) => p.name === 'Idempotency-Key')).toBe(false);
    expect(review.get.parameters.map((p: { name: string }) => p.name)).toEqual(['threadId', 'messageId', 'generation', 'beforeRevision', 'beforeGeneration', 'limit', 'operationId']);
    expect(review.post.responses).toEqual(expect.objectContaining({ '201': expect.any(Object), '400': expect.any(Object), '403': expect.any(Object), '409': expect.any(Object), '503': expect.any(Object) }));
    const schemas = doc.components.schemas;
    expect(schemas.InboxExtractionReviewCommand.oneOf).toHaveLength(7);
    for (const branch of schemas.InboxExtractionReviewCommand.oneOf) {
      expect(branch.additionalProperties).toBe(false);
      expect(branch.required).toContain('operationId');
      expect(branch.properties.expectedRevision.maximum).toBe(2147483646);
    }
    expect(schemas.InboxExtractionReviewResponse.oneOf).toHaveLength(2);
    const [saved, unavailable] = schemas.InboxExtractionReviewResponse.oneOf;
    expect(saved.additionalProperties).toBe(false);
    expect(saved.properties.original.additionalProperties).toBe(false);
    expect(saved.properties.state.additionalProperties).toBe(false);
    expect(saved.properties.quality.required).not.toContain('counterpartyInterventions');
    expect(saved.properties.quality.properties).not.toHaveProperty('accuracy');
    expect(saved.properties.original.properties.items.items.properties.quantity.anyOf[0]).toMatchObject({ type: 'string', pattern: '^(?:0|[1-9]\\d{0,13})(?:\\.\\d{1,4})?$' });
    expect(saved.properties.sourceSchemaVersion.anyOf).toContainEqual({ type: 'null' });
    expect(saved.properties.original.properties.completedAt.anyOf).toContainEqual({ type: 'null' });
    expect(unavailable.additionalProperties).toBe(false);
    expect(unavailable.required).toEqual(expect.arrayContaining(['currentGeneration', 'generations', 'nextGenerationCursor', 'operation', 'eligibility']));
    expect(unavailable.required).not.toContain('reviewId');
    expect(unavailable.properties).not.toHaveProperty('quality');
    expect(schemas.InboxExtractionReviewOperation.anyOf[0].oneOf[1].properties.receipt.oneOf[1]).toMatchObject({ additionalProperties: false, properties: { status: { const: 'withheld' } } });
  });
  it('distinguishes withheld counterparty state from withheld operation receipts', () => {
    const schemas = new ApiContractController().getOpenApiDocument().components.schemas as any;
    const state = schemas.InboxExtractionReviewResponse.oneOf[0].properties.state.properties.counterparty.oneOf[0];
    const receipt = schemas.InboxExtractionReviewOperation.anyOf[0].oneOf[1].properties.receipt.oneOf[1];
    expect(state).toEqual({
      type: 'object', additionalProperties: false,
      properties: { status: { type: 'string', const: 'withheld' }, reason: { type: 'string', const: 'current_company_access_required' } },
      required: ['status', 'reason'],
    });
    expect(receipt).toEqual({
      type: 'object', additionalProperties: false,
      properties: { status: { type: 'string', const: 'withheld' } },
      required: ['status'],
    });
  });
});

describe('ApiContractController', () => {
  it('publishes framework contract create, link, discovery and paginated backlink schemas', () => {
    const document = new ApiContractController().getOpenApiDocument();
    const schemas = document.components.schemas;
    const id = { type: 'string', format: 'uuid' };
    expect(schemas.CreateDirectTradeRecordRequest).toMatchObject({
      properties: { contractId: id, shipmentIds: { type: 'array', items: id } } });
    expect(schemas.DirectTradeRecord.properties).toMatchObject({ contract: { $ref: '#/components/schemas/TradeContract' },
      contractShipments: { items: { $ref: '#/components/schemas/TradeContractShipment' } } });
    const paths = document.paths;
    for (const path of ['/api/v1/trade-contracts/eligible', '/api/v1/trade-contracts/{id}/eligible-shipments',
      '/api/v1/trade-contracts/{id}/trades', '/api/v1/trade-contracts/{id}/shipments'] as const) {
      const get = paths[path].get;
      expect(get.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'offset' }), expect.objectContaining({ name: 'limit' })]));
      expect(get.responses['200'].content['application/json'].schema.required).toEqual(['items', 'nextOffset']);
    }
    expect(paths['/api/v1/trade-contracts/trades/{id}/link'].patch.requestBody.content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/TradeContractLink' });
    expect(schemas.TradeContractLink.required).toEqual(['contractId', 'expectedUpdatedAt']);
  });

  it('validates actual cost-redacted and cost-visible TRD responses without making request prices nullable', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const compile = (schema: object) => {
      // Zod's existing JSON Schema validator resolves $defs; relocate only the
      // emitted component-reference prefix, preserving all schema constraints.
      const wireSchema = JSON.stringify({ ...schema, $defs: doc.components.schemas })
        .replaceAll('#/components/schemas/', '#/$defs/');
      return fromJSONSchema(JSON.parse(wireSchema));
    };
    const response = compile(doc.paths['/api/v1/direct-trade-records/{id}'].get.responses['200'].content['application/json'].schema);
    const create = compile(doc.paths['/api/v1/direct-trade-records'].post.requestBody.content['application/json'].schema);
    const human: AuthUser = { id: '99a65c8d-7db0-4875-8606-ce5bdce23301', tenantId: 'synthetic', login: 'synthetic',
      displayName: 'Synthetic', roles: [], principalType: 'human', permissions: ['purchase_order.read'] };
    const line = { description: 'Customer item', quantity: 2, uom: 'pcs', purchaseUnitPrice: 10, saleUnitPrice: 20 };
    const source = { id: 'b49835e0-e1b5-4ca2-8ca7-d6285d6060c6', recordNo: 'TRD-SYNTHETIC', mode: 'direct_active', status: 'recorded',
      supplierCompanyName: 'Synthetic supplier', customerCompanyName: 'Synthetic customer', carrierName: null, trackingRef: null,
      voidedAt: null, voidedByUserId: null, voidedByName: null, voidReason: null, saleTotalAmount: '40.00', lines: [line] };
    const redacted = withDirectTradeCostVisibility(source, human);
    const visible = withDirectTradeCostVisibility(source, { ...human, permissions: ['purchase_order.read', 'pricing.cost.read'] });
    expect(redacted.lines[0]?.purchaseUnitPrice).toBeNull();
    expect(response.safeParse(redacted).success).toBe(true);
    expect(response.safeParse(visible).success).toBe(true);
    expect(redacted.lines[0]?.saleUnitPrice).toBe(20);
    expect(redacted.saleTotalAmount).toBe('40.00');
    expect(source.lines[0]?.purchaseUnitPrice).toBe(10);
    expect(doc.components.schemas.DirectTradeRecord.properties.lines.items).toEqual({ $ref: '#/components/schemas/DirectTradeRecordResponseLine' });
    expect(doc.components.schemas.CreateDirectTradeRecordRequest.properties.lines.items).toEqual({ $ref: '#/components/schemas/DirectTradeRecordLine' });
    const buyerPath = doc.paths['/api/v1/direct-trade-records/{id}/buyer-name'].patch;
    const buyer = compile(buyerPath.requestBody.content['application/json'].schema);
    const correction = { expectedUpdatedAt: '2026-12-08T06:00:00.000Z', reason: 'Verified spelling', customerCompanyName: 'Synthetic buyer' };
    expect(buyer.safeParse(correction).success).toBe(true);
    expect(buyer.safeParse({ ...correction, customerCompanyId: source.id }).success).toBe(false);
    expect(buyer.safeParse({ ...correction, reason: '' }).success).toBe(false);
    expect(buyerPath.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Idempotency-Key', required: true })]));
    expect(response.safeParse({ ...source, updatedAt: correction.expectedUpdatedAt, customerCompanyId: null, buyerNameHistory: [{
      id: source.id, createdAt: correction.expectedUpdatedAt, actorUserId: human.id, actorLogin: human.login,
      before: source.customerCompanyName, after: correction.customerCompanyName, reason: correction.reason,
    }] }).success).toBe(true);
    const request = { mode: 'direct_active', purchaseCurrencyCode: 'USD', lines: [line] };
    expect(create.safeParse({ ...request, contractId: source.id, shipmentIds: [source.id] }).success).toBe(true);
    expect(create.safeParse({ ...request, shipmentIds: [source.id] }).success).toBe(false);
    expect(create.safeParse(request).success).toBe(true);
    for (const purchaseUnitPrice of [null, '10', -1]) {
      expect(create.safeParse({ ...request, lines: [{ ...line, purchaseUnitPrice }] }).success).toBe(false);
    }
    expect(response.safeParse({ ...source, lines: [{ ...line, purchaseUnitPrice: -1 }] }).success).toBe(false);
    expect(response.safeParse({ ...source, lines: [{ ...line, purchaseUnitPrice: '10' }] }).success).toBe(false);
    expect(response.safeParse({ ...source, lines: [{ ...line, saleUnitPrice: null }] }).success).toBe(false);
    const minimalLine = { description: line.description, quantity: line.quantity, uom: line.uom };
    expect(response.safeParse({ ...source, lines: [minimalLine] }).success).toBe(true);
    expect(create.safeParse({ ...request, lines: [minimalLine] }).success).toBe(true);
    for (const missing of ['description', 'quantity', 'uom']) {
      const incomplete = Object.fromEntries(Object.entries(minimalLine).filter(([key]) => key !== missing));
      expect(response.safeParse({ ...source, lines: [incomplete] }).success).toBe(false);
      expect(create.safeParse({ ...request, lines: [incomplete] }).success).toBe(false);
    }
  });
  it('documents the shared extraction and typed policy public operations without invented idempotency', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const paths = doc.paths as Record<string, any>;
    const extraction = paths['/api/v1/inbox/{threadId}/messages/{messageId}/extraction'];
    const policy = paths['/api/v1/settings/email-extraction'];
    expect(extraction).toBeDefined();
    expect(policy).toBeDefined();
    expect(extraction.get['x-required-permissions']).toEqual(['inbox.read', 'products.read']);
    expect(extraction.post['x-required-permissions']).toEqual(['inbox.write', 'ai.use', 'products.read']);
    expect(extraction.post.requestBody.required).toBe(false);
    expect(extraction.post.requestBody.content['application/json'].schema).toEqual({ $ref: '#/components/schemas/InboxExtractionRequest' });
    expect(extraction.post.responses).toEqual(expect.objectContaining({ '201': expect.any(Object), '409': expect.any(Object), '429': expect.any(Object) }));
    expect(extraction.post.description).toMatch(/canonical GET/);
    expect(extraction.post.description).toMatch(/do not replay/i);
    expect(extraction.post.parameters.some((p: { name: string }) => p.name === 'Idempotency-Key')).toBe(false);
    expect(policy.get['x-required-permissions']).toEqual(['settings.read']);
    expect(policy.patch['x-required-permissions']).toEqual(['settings.manage']);
    expect(policy.patch.responses).toEqual(expect.objectContaining({ '409': expect.any(Object), '503': expect.any(Object) }));
    const schemas = doc.components.schemas as Record<string, any>;
    expect(schemas.InboxExtractionRequest.oneOf[0]).toMatchObject({ additionalProperties: false, properties: { rerank: { type: 'boolean' } } });
    expect(schemas.InboxExtractionRequest.oneOf[1]).toMatchObject({ required: ['mode', 'expectedGeneration', 'expectedSourceHash'], properties: { expectedGeneration: { maximum: Number.MAX_SAFE_INTEGER }, expectedSourceHash: { pattern: '^[a-f0-9]{64}$' } } });
    expect(schemas.EmailExtractionPolicyUpdateRequest).toMatchObject({ additionalProperties: false, required: ['expectedPolicyHash', 'confidenceThreshold', 'falseSkuPatterns'] });
    expect(schemas.InboxExtractionResponse.required).not.toContain('matching');
    expect(schemas.InboxExtractionItem.required).not.toContain('matching');
    expect(schemas.InboxProductCandidate.required).not.toContain('matchKind');
    expect(schemas.InboxSenderProjection.additionalProperties).toBe(false);
    expect(schemas.InboxSenderProjection.properties).not.toHaveProperty('retrievedRows');
    expect(schemas.InboxSenderProjection.properties).not.toHaveProperty('senderHash');
    expect(schemas.InboxSenderProjection.properties).not.toHaveProperty('truncated');
  });
  it('documents the public API token, resolver, and RFQ action contracts', () => {
    const doc = new ApiContractController().getOpenApiDocument();

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.components.securitySchemes.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
    expect(doc.components.schemas).toEqual(
      expect.objectContaining({
        ApiToken: expect.any(Object),
        CreateApiTokenRequest: expect.any(Object),
        PortalApiToken: expect.any(Object),
        CreatePortalApiTokenRequest: expect.any(Object),
        EntityResolutionResponse: expect.any(Object),
        PortalCreateRfqRequest: expect.any(Object),
        PublicCreateCompanyRequest: expect.any(Object),
        PublicUpdateCompanyRequest: expect.any(Object),
        PublicCreateRfqRequest: expect.any(Object),
        RfqWorkspace: expect.any(Object),
        PrepareCreateRfqResponse: expect.any(Object),
        ConfirmCreateRfqResponse: expect.any(Object),
      }),
    );
    expect(doc.components.schemas.ApiToken.properties).not.toHaveProperty(
      'permissions',
    );
    expect(
      doc.components.schemas.CreateApiTokenRequest.properties,
    ).not.toHaveProperty('permissions');

    expect(
      doc.paths['/api/v1/entities/resolve/company'].post.requestBody,
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ResolveCompanyRequest' },
        },
      },
    });
    expect(
      doc.paths['/api/v1/actions/rfqs/prepare'].post.responses['200'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/PrepareCreateRfqResponse' },
        },
      },
    });
  });

  it('documents idempotent company creation and patch semantics', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const create = doc.paths['/api/v1/companies'].post;
    const update = doc.paths['/api/v1/companies/{id}'].patch;

    expect(create.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/PublicCreateCompanyRequest',
    });
    expect(update.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/PublicUpdateCompanyRequest',
    });
    expect(create.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    expect(update.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    for (const schema of [doc.components.schemas.PublicCreateCompanyRequest, doc.components.schemas.PublicUpdateCompanyRequest]) {
      expect(schema.properties.addresses).toMatchObject({
        type: 'array', items: { additionalProperties: false, required: ['addressType', 'line1', 'city', 'countryCode'],
          properties: { line2: { type: 'string' }, postalCode: { type: 'string' } } },
      });
    }
    expect(doc.components.schemas.PublicUpdateCompanyRequest).toMatchObject({
      minProperties: 1,
    });
  });

  it('documents direct REST RFQ writes as idempotent and company-id based', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const create = doc.paths['/api/v1/rfqs'].post;
    const update = doc.paths['/api/v1/rfqs/{id}'].patch;
    const status = doc.paths['/api/v1/rfqs/{id}/status'].patch;

    expect(create.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/PublicCreateRfqRequest',
    });
    expect(create.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    expect(update.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key' }),
    );
    expect(status.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key' }),
    );
  });

  it('documents Idempotency-Key retry semantics for RFQ confirm', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const confirm = doc.paths['/api/v1/actions/rfqs/confirm'].post;

    expect(confirm.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/ConfirmCreateRfqRequest',
    });
    expect(confirm.parameters).toContainEqual(
      expect.objectContaining({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        schema: { type: 'string', maxLength: 160 },
      }),
    );
    expect(confirm.parameters[0].description).toContain('24 hours');
    expect(confirm.responses['409']).toEqual({
      $ref: '#/components/responses/Conflict',
    });
  });

  it('documents portal API tokens and portal MCP-readable endpoints', () => {
    const doc = new ApiContractController().getOpenApiDocument();

    expect(doc.paths['/portal/api/v1/tokens'].post.requestBody.content).toEqual(
      expect.objectContaining({
        'application/json': expect.objectContaining({
          schema: { $ref: '#/components/schemas/CreatePortalApiTokenRequest' },
        }),
      }),
    );
    expect(doc.paths['/portal/api/v1/rfqs'].post.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    expect(doc.paths).toEqual(
      expect.objectContaining({
        '/portal/api/v1/me': expect.any(Object),
        '/portal/api/v1/orders': expect.any(Object),
        '/portal/api/v1/shipments': expect.any(Object),
        '/portal/api/v1/balance': expect.any(Object),
        '/portal/api/v1/documents': expect.any(Object),
        '/portal/api/v1/quotations': expect.any(Object),
        '/portal/api/v1/quotations/{id}/accept': expect.any(Object),
        '/portal/api/v1/quotations/{id}/decline': expect.any(Object),
        '/portal/api/v1/quotations/{id}/discuss': expect.any(Object),
      }),
    );
    for (const action of ['accept', 'decline', 'discuss']) {
      const decision =
        doc.paths[`/portal/api/v1/quotations/{id}/${action}`].post;
      expect(decision.parameters).toContainEqual(
        expect.objectContaining({
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
        }),
      );
      expect(decision.responses['409']).toEqual({
        $ref: '#/components/responses/Conflict',
      });
    }
  });

  it('documents the routine operational MCP surface and exact approval contracts', () => {
    const doc = new ApiContractController().getOpenApiDocument();

    expect(doc.paths).toEqual(
      expect.objectContaining({
        '/api/v1/tasks': expect.any(Object),
        '/api/v1/quotations': expect.any(Object),
        '/api/v1/sales-orders': expect.any(Object),
        '/api/v1/purchase-orders': expect.any(Object),
        '/api/v1/direct-trade-records': expect.any(Object),
        '/api/v1/direct-trade-records/{id}': expect.any(Object),
        '/api/v1/direct-trade-records/{id}/void': expect.any(Object),
        '/api/v1/shipments': expect.any(Object),
        '/api/v1/balances': expect.any(Object),
        '/api/v1/management/dashboard': expect.any(Object),
      }),
    );
    expect(doc.paths['/api/v1/tasks/{id}'].patch.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    expect(
      doc.paths['/api/v1/quotations/{id}/request-approval'].post.requestBody
        .content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/RequestQuotationApproval' });
    expect(
      doc.paths['/api/v1/quotations'].post.requestBody.content[
        'application/json'
      ].schema,
    ).toEqual({ $ref: '#/components/schemas/PublicCreateQuotationRequest' });
    expect(
      doc.components.schemas.PublicCreateQuotationRequest.properties.lines.items
        .required,
    ).toContain('unitPrice');
    expect(
      doc.components.schemas.PublicTaskUpdateRequest.properties,
    ).not.toHaveProperty('executorId');
    expect(
      doc.paths['/api/v1/direct-trade-records'].post.parameters,
    ).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    expect(
      doc.components.schemas.CreateDirectTradeRecordRequest.properties,
    ).toHaveProperty('trackingRef');
    expect(
      doc.paths['/api/v1/direct-trade-records'].get.parameters,
    ).toContainEqual(
      expect.objectContaining({ name: 'includeVoided', schema: { type: 'boolean' } }),
    );
    const voidOperation =
      doc.paths['/api/v1/direct-trade-records/{id}/void'].patch;
    expect(
      doc.paths['/api/v1/direct-trade-records/{id}'].get.parameters,
    ).toContainEqual(
      expect.objectContaining({
        name: 'id',
        schema: { type: 'string', format: 'uuid' },
      }),
    );
    expect(
      doc.paths['/api/v1/direct-trade-records/{id}'].get.responses['200']
        .content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/DirectTradeRecord' });
    expect(
      doc.paths['/api/v1/direct-trade-records'].get.responses['200']
        .content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/DirectTradeRecordPage' });
    expect(doc.components.schemas.DirectTradeRecordPage.properties).toEqual(
      expect.objectContaining({
        voidedTotal: expect.objectContaining({ type: 'integer', minimum: 0 }),
      }),
    );
    expect(voidOperation.parameters).toContainEqual(
      expect.objectContaining({
        name: 'id',
        schema: { type: 'string', format: 'uuid' },
      }),
    );
    expect(voidOperation.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', required: true }),
    );
    expect(voidOperation.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/VoidDirectTradeRecordRequest',
    });
    expect(
      doc.components.schemas.VoidDirectTradeRecordRequest.properties.reason,
    ).toMatchObject({ minLength: 5, maxLength: 1000 });
    expect(doc.components.schemas.DirectTradeRecord.properties).toEqual(
      expect.objectContaining({
        voidedAt: expect.any(Object),
        voidedByUserId: expect.any(Object),
        voidedByName: expect.any(Object),
        voidReason: expect.any(Object),
      }),
    );
  });

  it('documents sales-order demand eligibility and idempotent inquiry creation', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const eligible =
      doc.paths[
        '/api/v1/procurement/demand-groups/{demandGroupId}/eligible-suppliers'
      ].get;
    const create =
      doc.paths['/api/v1/procurement/demand-groups/{demandGroupId}/inquiries']
        .post;

    expect(
      eligible.responses['200'].content['application/json'].schema,
    ).toEqual({ $ref: '#/components/schemas/EligibleDemandSuppliersResult' });
    expect(create.parameters).toContainEqual(
      expect.objectContaining({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
      }),
    );
    expect(create.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/CreateDemandSourcingInquiriesRequest',
    });
    expect(create.responses['200'].content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/CreateSourcingInquiriesResult',
    });
    expect(
      doc.components.schemas.CreateDemandSourcingInquiriesRequest.properties
        .selections.minItems,
    ).toBe(1);
  });
});

describe('controlled extraction action OpenAPI contract', () => {
  it('validates minimized expiration without inventing retained payload or rollback', () => {
    const expired = { schemaVersion: 1, status: 'expired', actionId: 'action', operationId: 'operation',
      preparedHash: 'a'.repeat(64), createdAt: '2026-10-23T00:00:00.000Z', expiresAt: '2026-10-23T01:00:00.000Z',
      eligibility: { eligible: false, reason: 'expired' }, prepared: null, receipt: null,
      committedAt: null, payloadMinimized: true };
    expect(inboxExtractionActionResponseSchema.safeParse(expired).success).toBe(true);
    expect(inboxExtractionActionResponseSchema.safeParse({ ...expired, prepared: {} }).success).toBe(false);
    expect(inboxExtractionActionResponseSchema.safeParse({ schemaVersion: 1, status: 'not_observed', acknowledgement: 'rolled_back' }).success).toBe(false);
    expect(inboxExtractionActionErrorSchema.safeParse({ code: 'EMAIL_ACTION_PERSISTENCE_UNAVAILABLE', operationId: 'operation', acknowledgement: 'unknown' }).success).toBe(true);
    expect(inboxExtractionActionErrorSchema.safeParse({}).success).toBe(false);
  });
  it('registers all nine strict commands and explicit confirmation/recovery', () => {
    const doc = new ApiContractController().getOpenApiDocument() as any;
    const root = '/api/v1/inbox/{threadId}/messages/{messageId}/extraction/actions';
    expect(doc.paths[root].get['x-query-schema']).toEqual({ $ref: '#/components/schemas/InboxExtractionActionLookup' });
    expect(doc.paths[`${root}/prepare`].post.requestBody.content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/InboxExtractionActionPrepare' });
    expect(doc.paths[`${root}/confirm`].post.description).toMatch(/Never retry automatically/);
    const schemas = doc.components.schemas;
    const commands = schemas.InboxExtractionActionPrepare.oneOf ?? schemas.InboxExtractionActionPrepare.anyOf;
    expect(commands.map((command: any) => command.properties.kind.const).sort()).toEqual([
      'company.create', 'product.create', 'quotation.add', 'quotation.create', 'rfq.add', 'rfq.create',
      'sales_order.add', 'sales_order.create', 'supplier_price.update',
    ]);
    for (const command of commands) {
      expect(command.additionalProperties).toBe(false);
      expect(command.required).toEqual(expect.arrayContaining(['operationId', 'reviewId', 'expectedOriginalHash', 'items', 'operatorInput']));
      expect(command.properties.operatorInput.additionalProperties).toBe(false);
    }
    expect(schemas.InboxExtractionActionConfirm.properties.confirmed.const).toBe(true);
    expect(schemas.InboxExtractionActionConfirm.additionalProperties).toBe(false);
    const lookup = schemas.InboxExtractionActionLookup.anyOf ?? schemas.InboxExtractionActionLookup.oneOf;
    expect(lookup.map((branch: any) => branch.required)).toEqual([['actionId'], ['operationId']]);
    expect(lookup.every((branch: any) => branch.additionalProperties === false)).toBe(true);
  });

  it('has no unrestricted object escapes anywhere in action wire schemas', () => {
    const schemas = new ApiContractController().getOpenApiDocument().components.schemas as any;
    function inspect(value: any): void {
      if (!value || typeof value !== 'object') return;
      if (value.type === 'object') {
        expect(value.additionalProperties).toBe(false);
        expect(value.properties).toBeDefined();
      }
      for (const nested of Object.values(value)) {
        if (Array.isArray(nested)) nested.forEach(inspect);
        else inspect(nested);
      }
    }
    for (const name of ['InboxExtractionActionPrepare', 'InboxExtractionActionLookup', 'InboxExtractionActionConfirm',
      'InboxExtractionActionResponse', 'InboxExtractionActionError']) inspect(schemas[name]);
    const responses = schemas.InboxExtractionActionResponse.anyOf ?? schemas.InboxExtractionActionResponse.oneOf;
    const withheld = responses.find((entry: any) => entry.properties.status.const === 'withheld');
    expect(Object.keys(withheld.properties).sort()).toEqual(['reason', 'schemaVersion', 'status']);
    const unknown = responses.find((entry: any) => entry.properties.status.const === 'not_observed');
    expect(unknown.properties.acknowledgement.const).toBe('unknown');
    const prepared = responses.find((entry: any) => entry.properties.status.const === 'prepared');
    expect(prepared.properties.prepared.anyOf ?? prepared.properties.prepared.oneOf).toHaveLength(9);
  });
});
