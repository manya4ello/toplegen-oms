/** Public aliases share native actor-bound review, receipt and attachment storage. */
export function customerPoApiPaths() {
  const text = { type: 'string' };
  const uuid = { ...text, format: 'uuid' };
  const hash = { ...text, pattern: '^[a-f0-9]{64}$' };
  const header = {
    name: 'Idempotency-Key',
    in: 'header',
    required: true,
    schema: { ...text, minLength: 1, maxLength: 160 },
  };
  const param = (name: string) => ({
    name,
    in: 'path',
    required: true,
    schema: uuid,
  });
  const responses = {
    200: { description: 'Reviewed preview or receipt' },
    201: { description: 'Saved or exact replay' },
    400: { description: 'Invalid request or missing evidence' },
    401: { description: 'Employee bearer credential required' },
    403: { description: 'Permission or principal denied' },
    404: { description: 'Unavailable to this actor in this tenant' },
    409: { description: 'Source, tax ID, state or operation conflict' },
  };
  const body = (schema: unknown, mime = 'application/json') => ({
    required: true,
    content: { [mime]: { schema } },
  });
  const source = {
    type: 'object',
    required: [
      'sourceReference',
      'sourceIssuedAt',
      'executionAssessment',
      'currencyCode',
      'paymentTerms',
      'incoterm',
      'lines',
      'files',
    ],
    properties: {
      customerCompanyId: { type: ['string', 'null'], format: 'uuid' },
      customerTaxId: { ...text, maxLength: 100 },
      sourceReference: text,
      sourceIssuedAt: { ...text, format: 'date' },
      executionAssessment: { enum: ['not_executed', 'executed', 'unknown'] },
      currencyCode: text,
      paymentTerms: text,
      incoterm: text,
      sourceFacts: {
        type: 'object',
        properties: { customerParty: text, supplierParty: text },
        additionalProperties: text,
      },
      lines: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['lineId', 'requestedText', 'quantity', 'unitPrice'],
          properties: {
            lineId: text,
            productId: { type: ['string', 'null'], format: 'uuid' },
            requestedText: text,
            quantity: { type: 'number' },
            unitPrice: { type: 'number' },
            uom: text,
          },
        },
      },
      files: {
        type: 'array',
        minItems: 1,
        maxItems: 10,
        items: {
          type: 'object',
          required: [
            'fileId',
            'fileName',
            'fileSize',
            'mimeType',
            'contentHash',
          ],
          properties: {
            fileId: text,
            fileName: text,
            mimeType: text,
            fileSize: { type: 'integer' },
            contentHash: hash,
            upstreamAttachmentId: uuid,
          },
        },
      },
    },
  };
  const base = '/api/v1/sales-orders';
  const review = base + '/customer-po-import';
  const binary = { type: 'string', format: 'binary' };
  return {
    [review + '/preview']: {
      post: {
        operationId: 'previewCustomerPoImport',
        'x-required-permissions': ['sales_order.read'],
        description:
          'Employee review. Omit the company for a not_executed draft and supply sourceFacts.customerParty from the PO. Selecting a CRM customer requires an exact customerTaxId match.',
        requestBody: body(source),
        responses,
      },
    },
    [review + '/preview/{previewId}']: {
      get: {
        operationId: 'getCustomerPoImport',
        'x-required-permissions': ['sales_order.read'],
        parameters: [param('previewId')],
        description:
          'Read the current actor’s reviewed input, original descriptors and import receipt.',
        responses,
      },
    },
    [review + '/apply']: {
      post: {
        operationId: 'applyCustomerPoImport',
        'x-required-permissions': ['sales_order.read', 'sales_order.manage'],
        parameters: [header],
        requestBody: body(
          {
            type: 'object',
            required: ['payload'],
            properties: {
              payload: {
                ...text,
                description:
                  'JSON object with previewId, previewHash and acknowledgedLineIds',
              },
              fileIds: {
                ...text,
                description:
                  'Ordered JSON array of fileIds corresponding to files',
              },
              files: { type: 'array', items: binary, maxItems: 10 },
            },
          },
          'multipart/form-data',
        ),
        description:
          'Send unchanged reviewed bytes. After an uncertain response, look up the preview; replay completed work with the same payload and key without files.',
        responses,
      },
    },
    [base + '/{orderId}/customer-evidence']: {
      post: {
        operationId: 'attachCustomerPoBuyerEvidence',
        'x-required-permissions': ['sales_order.manage', 'sales_order.read'],
        parameters: [param('orderId'), header],
        requestBody: body(
          { type: 'object', required: ['file'], properties: { file: binary } },
          'multipart/form-data',
        ),
        responses,
      },
    },
    [base + '/{orderId}/customer-resolution']: {
      post: {
        operationId: 'resolveCustomerPoBuyer',
        'x-required-permissions': [
          'sales_order.manage',
          'sales_order.read',
          'companies.read',
        ],
        parameters: [param('orderId'), header],
        description:
          'Bind to an active, visible customer by exact tax ID. Create additionally requires companies.write. If the original lacks a tax ID, transcribe the ID from an independent stored document and supply its attachment ID and reason. Successful resolution and audit commit atomically.',
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['mode'],
          properties: {
            mode: { enum: ['bind', 'create'] },
            companyId: uuid,
            confirmedTaxId: { ...text, maxLength: 100 },
            supportingAttachmentId: uuid,
            reason: { ...text, maxLength: 2000 },
          },
        }),
        responses,
      },
    },
  };
}
