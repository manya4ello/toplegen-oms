const uuid = { type: 'string', format: 'uuid' };
const text = { type: 'string', minLength: 1, maxLength: 500 };
const kind = { type: 'string', enum: ['product.create', 'inventory.current_balance'] };
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const json = (schema: unknown) => ({ 'application/json': { schema } });
const parameter = (name: string, schema: unknown, required = false) => ({ name, in: 'query', required, schema });
const response = { type: 'object', properties: {
  actionId: uuid, kind, operationId: uuid, previewHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  status: { type: 'string', enum: ['prepared', 'blocked', 'expired', 'committed', 'missing'] },
  expiresAt: { type: 'string', format: 'date-time' }, preview: { type: 'object' }, receipt: { type: ['object', 'null'] },
}, required: ['status'] };
const responses = (successCode: '200' | '201', description: string, schema: unknown = response) => ({
  [successCode]: { description, content: json(schema) },
  '400': { description: 'Invalid or missing explicit fields; no effect' },
  '401': { description: 'Tenant bearer authentication required' },
  '403': { description: 'Missing current permissions or unsupported principal' },
  '404': { description: 'Action not owned by this actor/tenant' },
  '409': { description: 'Changed state, consumed/expired preview or operation-key conflict; read original action' },
  '503': { description: 'Unavailable; a failed acknowledgement does not prove rollback. Recover with GET.' },
});

export function inventoryAgentPaths() {
  const product = object({ internalCode: text, defaultName: text, baseUom: text, isActive: { type: 'boolean' },
    tracksSerial: { type: 'boolean' }, tracksBatch: { type: 'boolean' }, brand: text, manufacturer: text,
    category: text, description: { type: 'string' }, manufacturerPartNumber: { type: ['string', 'null'] },
  }, ['internalCode', 'defaultName', 'baseUom', 'isActive']);
  const line = object({ productId: uuid, uom: text, countedQuantity: { type: 'number', minimum: 0 },
    wholeProductAcknowledged: { type: 'boolean', description: 'Must be true for untracked products: the count is for the entire product, not one lot.' },
    serialNumber: text, batchNumber: text,
  }, ['productId', 'uom', 'countedQuantity', 'wholeProductAcknowledged']);
  const ids = { type: 'array', maxItems: 100, items: uuid };
  const prepare = { oneOf: [
    object({ kind: { const: 'product.create' }, operationId: uuid, product }),
    object({ kind: { const: 'inventory.current_balance' }, operationId: uuid,
      mode: { type: 'string', description: 'current_balance is supported. Historical reconstruction returns a blocked preview.' },
      sourceReference: text, observedAt: { type: 'string', format: 'date-time' },
      lines: { type: 'array', minItems: 1, maxItems: 100, items: line }, excludedProductIds: ids,
      kits: { type: 'array', maxItems: 100, items: object({ kitProductId: uuid, complete: { type: 'boolean' }, compositionConfirmed: { type: 'boolean' }, componentProductIds: ids }) },
    }),
  ] };
  const conditional = ['product.create: products.read + products.write', 'inventory.current_balance: inventory.read + inventory.write + products.read'];
  const list = (resource: string) => ({ get: { operationId: `listInventory${resource}`, summary: `Read native inventory ${resource.toLowerCase()}`,
    'x-required-permissions': ['inventory.read'], parameters: [parameter('productId', uuid), parameter('limit', { type: 'integer', minimum: 1, maximum: 100 }), parameter('offset', { type: 'integer', minimum: 0 })],
    responses: responses('200', 'Paginated native records without customer workspace links', { type: 'object' }),
  } });
  return {
    '/api/v1/inventory/capabilities': { get: { operationId: 'getInventoryCapabilities', summary: 'Discover supported capabilities and current permission gaps',
      responses: responses('200', 'Support and required/current permission metadata; no business data', { type: 'object' }) } },
    '/api/v1/inventory/balances': list('Balances'),
    '/api/v1/inventory/movements': list('Movements'),
    '/api/v1/inventory/actions/prepare': { post: { operationId: 'prepareInventoryAction', summary: 'Persist a preview without creating products or movements',
      description: 'Tenant bearer only. Explicit source/observation, canonical UUID/unit and complete remaining kit facts. No history/finance reconstruction. Retain operationId. Missing/contradictory facts block or reject; confirm only after explicit acceptance.',
      'x-conditional-permissions': conditional, requestBody: { required: true, content: json(prepare) }, responses: responses('201', 'Immutable preview and blockers') } },
    '/api/v1/inventory/actions/{actionId}/confirm': { post: { operationId: 'confirmInventoryAction', summary: 'Atomically confirm one owned unchanged preview',
      description: 'Original actor; stored action kind determines current permissions. Same key/body replay returns the original receipt. A different key cannot consume an applied preview. On uncertainty GET by action; never automatically POST.',
      'x-conditional-permissions': conditional, parameters: [{ name: 'actionId', in: 'path', required: true, schema: uuid }],
      requestBody: { required: true, content: json(object({ operationId: uuid, previewHash: { type: 'string', pattern: '^[a-f0-9]{64}$' }, confirmed: { const: true } })) },
      responses: responses('201', 'Committed durable receipt, including explicit no-op receipt') } },
    '/api/v1/inventory/actions/lookup': { get: { operationId: 'getInventoryAction', summary: 'Read an actor-owned action or receipt without mutation',
      description: 'missing/prepared does not prove a timed-out write rolled back. Read-only recovery survives restart; committed receipts do not expire with preview TTL.',
      'x-conditional-permissions': ['product.create: products.read', 'inventory.current_balance: inventory.read'],
      parameters: [parameter('kind', kind, true), parameter('operationId', uuid, true), parameter('by', { type: 'string', enum: ['prepare', 'confirm', 'action'], default: 'prepare' })],
      responses: responses('200', 'Prepared/blocked/expired/committed state or missing') } },
  };
}
