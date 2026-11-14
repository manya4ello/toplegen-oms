/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { AiClientFactory } from '../ai/ai-client.factory';
import { ForbiddenException } from '@nestjs/common';
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  AuthenticationError,
  BadRequestError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from 'openai';
import { OpenAiSupplierResponseOcrProvider } from './supplier-response-ocr.provider';

describe('OpenAiSupplierResponseOcrProvider', () => {
  const originalOpenAiKey = process.env.OPENAI_API_KEY;

  afterEach(() => {
    process.env.OPENAI_API_KEY = originalOpenAiKey;
    jest.restoreAllMocks();
  });

  function setup(input?: {
    aiEnabled?: boolean;
    active?: boolean;
    credentials?: { apiKey?: string; model?: string };
  }) {
    const create = jest.fn();
    const getClient = jest.fn().mockResolvedValue({ responses: { create } });
    const configured = (input?.aiEnabled ?? true)
      && (input?.active ?? true)
      && (input?.credentials?.apiKey ?? 'tenant-key').trim().length > 0
      && (input?.credentials?.model ?? 'tenant-vision-model').trim().length > 0;
    const getTenantAiConfig = jest.fn().mockImplementation(() => {
      if (!configured) throw new ForbiddenException('AI provider is unavailable');
      return Promise.resolve({
        providerCode: 'openai',
        model: input?.credentials?.model ?? 'tenant-vision-model',
      });
    });
    const factory = { getClient, getTenantAiConfig } as unknown as AiClientFactory;
    return {
      create,
      getClient,
      provider: new OpenAiSupplierResponseOcrProvider(factory),
    };
  }

  it.each([
    [{ aiEnabled: false }, 'AI_UNAVAILABLE'],
    [{ active: false }, 'AI_UNAVAILABLE'],
    [
      { credentials: { apiKey: '', model: 'tenant-model' } },
      'AI_UNAVAILABLE',
    ],
    [
      { credentials: { apiKey: 'tenant-key', model: '' } },
      'AI_UNAVAILABLE',
    ],
  ])(
    'fails closed before provider client for missing tenant configuration',
    async (config, code) => {
      process.env.OPENAI_API_KEY = 'must-not-be-used';
      const { provider, getClient, create } = setup(config);
      await expect(
        provider.transcribe({
          buffer: Buffer.from('image'),
          fileName: 'quote.png',
          mimeType: 'image/png',
          inputHash: 'hash',
        }),
      ).resolves.toMatchObject({ status: 'needs_manual', failureCode: code });
      expect(getClient).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('uses the tenant model and confirmed image Responses API shape', async () => {
    const { provider, create } = setup();
    create.mockResolvedValue({
      id: 'resp-image',
      status: 'completed',
      error: null,
      incomplete_details: null,
      output_text: 'SKU-1 | 10 PCS | USD 5',
    });
    await expect(
      provider.transcribe({
        buffer: Buffer.from('image'),
        fileName: 'quote.png',
        mimeType: 'image/png',
        inputHash: 'hash',
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      provider: 'openai',
      model: 'tenant-vision-model',
      responseId: 'resp-image',
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'tenant-vision-model',
        input: [
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({ type: 'input_text' }),
              expect.objectContaining({ type: 'input_image', detail: 'high' }),
            ]),
          }),
        ],
      }),
      { maxRetries: 0, timeout: 120_000 },
    );
  });

  it('uses inline PDF input_file with high detail and stores only sanitized output fields', async () => {
    const { provider, create } = setup();
    create.mockResolvedValue({
      id: 'resp-pdf',
      status: 'completed',
      error: null,
      incomplete_details: null,
      output_text: '  SKU-2\r\n[unreadable]\u0000  ',
    });
    await expect(
      provider.transcribe({
        buffer: Buffer.from('%PDF-1.4'),
        fileName: 'quote.pdf',
        mimeType: 'application/pdf',
        inputHash: 'hash',
      }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      responseId: 'resp-pdf',
      text: 'SKU-2\n[unreadable]',
    });
    const call = create.mock.calls[0]?.[0];
    expect(call.input[0].content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'input_file',
          filename: 'quote.pdf',
          file_data: expect.stringMatching(/^data:application\/pdf;base64,/),
        }),
      ]),
    );
  });

  it('returns explicit manual/failed outcomes for empty output and unclassified provider failure', async () => {
    const empty = setup();
    empty.create.mockResolvedValue({
      id: 'resp-empty',
      status: 'completed',
      error: null,
      incomplete_details: null,
      output_text: '   ',
    });
    await expect(
      empty.provider.transcribe({
        buffer: Buffer.from('image'),
        fileName: 'quote.png',
        mimeType: 'image/png',
        inputHash: 'hash',
      }),
    ).resolves.toMatchObject({
      status: 'needs_manual',
      failureCode: 'OCR_EMPTY_OUTPUT',
    });

    const failed = setup();
    failed.create.mockRejectedValue(new Error('provider timeout'));
    await expect(
      failed.provider.transcribe({
        buffer: Buffer.from('image'),
        fileName: 'quote.png',
        mimeType: 'image/png',
        inputHash: 'hash',
      }),
    ).resolves.toMatchObject({
      status: 'failed',
      failureCode: 'OCR_PROVIDER_UNCLASSIFIED',
      failureDetail: 'OCR provider failed with an unclassified error',
      retryable: false,
    });
  });

  it.each([
    {
      name: 'authentication',
      error: new AuthenticationError(
        401,
        { code: 'invalid_api_key', message: 'sk-secret-auth' },
        undefined,
        new Headers(),
      ),
      status: 'needs_manual',
      failureCode: 'OCR_PROVIDER_AUTH_INVALID',
      retryable: undefined,
    },
    {
      name: 'access denial',
      error: new PermissionDeniedError(
        403,
        { message: 'forbidden sk-secret-access' },
        undefined,
        new Headers(),
      ),
      status: 'needs_manual',
      failureCode: 'OCR_PROVIDER_ACCESS_DENIED',
      retryable: undefined,
    },
    {
      name: 'bad input',
      error: new BadRequestError(
        400,
        { code: 'invalid_image', message: 'bad bytes AAAA-secret-payload' },
        undefined,
        new Headers(),
      ),
      status: 'needs_manual',
      failureCode: 'OCR_PROVIDER_INPUT_REJECTED',
      retryable: undefined,
    },
    {
      name: 'unprocessable input',
      error: new UnprocessableEntityError(
        422,
        { message: 'invalid file contents' },
        undefined,
        new Headers(),
      ),
      status: 'needs_manual',
      failureCode: 'OCR_PROVIDER_INPUT_REJECTED',
      retryable: undefined,
    },
    {
      name: 'missing capability',
      error: new NotFoundError(
        404,
        { message: 'model missing' },
        undefined,
        new Headers(),
      ),
      status: 'needs_manual',
      failureCode: 'OCR_PROVIDER_CAPABILITY_UNAVAILABLE',
      retryable: undefined,
    },
    {
      name: 'request conflict',
      error: new ConflictError(
        409,
        { message: 'temporary conflict' },
        undefined,
        new Headers(),
      ),
      status: 'failed',
      failureCode: 'OCR_PROVIDER_CONFLICT',
      retryable: true,
    },
    {
      name: 'rate limit',
      error: new RateLimitError(
        429,
        { message: 'rate limited' },
        undefined,
        new Headers(),
      ),
      status: 'failed',
      failureCode: 'OCR_PROVIDER_RATE_LIMITED',
      retryable: true,
    },
    {
      name: 'server failure',
      error: new InternalServerError(
        503,
        { message: 'upstream unavailable' },
        undefined,
        new Headers(),
      ),
      status: 'failed',
      failureCode: 'OCR_PROVIDER_UNAVAILABLE',
      retryable: true,
    },
    {
      name: 'timeout',
      error: new APIConnectionTimeoutError({ message: 'request timed out' }),
      status: 'failed',
      failureCode: 'OCR_PROVIDER_TIMEOUT',
      retryable: true,
    },
    {
      name: 'connection failure',
      error: new APIConnectionError({ message: 'network unavailable' }),
      status: 'failed',
      failureCode: 'OCR_PROVIDER_CONNECTION_FAILED',
      retryable: true,
    },
  ])(
    'classifies $name without persisting provider secrets',
    async ({ error, status, failureCode, retryable }) => {
      const { provider, create } = setup();
      create.mockRejectedValue(error);
      const outcome = await provider.transcribe({
        buffer: Buffer.from('secret-binary-input'),
        fileName: 'quote.png',
        mimeType: 'image/png',
        inputHash: 'hash',
      });
      expect(outcome).toMatchObject({ status, failureCode });
      if (status === 'failed') expect(outcome).toMatchObject({ retryable });
      expect(outcome.failureDetail).not.toContain('sk-secret');
      expect(outcome.failureDetail).not.toContain('AAAA-secret-payload');
      expect(outcome.failureDetail).not.toContain('secret-binary-input');
    },
  );

  it.each([
    ['server_error', 'failed', 'OCR_PROVIDER_UNAVAILABLE', true],
    ['rate_limit_exceeded', 'failed', 'OCR_PROVIDER_RATE_LIMITED', true],
    ['invalid_image', 'needs_manual', 'OCR_PROVIDER_INPUT_REJECTED', undefined],
    [
      'unsupported_image_media_type',
      'needs_manual',
      'OCR_PROVIDER_CAPABILITY_UNAVAILABLE',
      undefined,
    ],
  ])(
    'classifies failed provider response code %s as %s/%s',
    async (code, status, failureCode, retryable) => {
      const { provider, create } = setup();
      create.mockResolvedValue({
        id: 'resp-failed',
        status: 'failed',
        error: { code, message: 'provider detail must not be persisted' },
        incomplete_details: null,
        output_text: 'must not be accepted',
      });
      const outcome = await provider.transcribe({
        buffer: Buffer.from('image'),
        fileName: 'quote.png',
        mimeType: 'image/png',
        inputHash: 'hash',
      });
      expect(outcome).toMatchObject({ status, failureCode });
      if (status === 'failed') expect(outcome).toMatchObject({ retryable });
      expect(outcome.failureDetail).not.toContain(
        'provider detail must not be persisted',
      );
    },
  );

  it.each([
    [
      {
        id: 'resp-incomplete',
        status: 'incomplete',
        error: null,
        incomplete_details: { reason: 'max_output_tokens' },
        output_text: 'partial text',
      },
      'OCR_PROVIDER_OUTPUT_LIMIT',
      'needs_manual',
    ],
    [
      {
        id: 'resp-failed',
        status: 'failed',
        error: { code: 'server_error', message: 'failed' },
        incomplete_details: null,
        output_text: 'must not be accepted',
      },
      'OCR_PROVIDER_UNAVAILABLE',
      'failed',
    ],
    [
      {
        id: '   ',
        status: 'completed',
        error: null,
        incomplete_details: null,
        output_text: 'text without identity',
      },
      'OCR_RESPONSE_MALFORMED',
      'failed',
    ],
  ])(
    'never accepts incomplete, failed, or identity-less provider responses',
    async (response, code, status) => {
      const { provider, create } = setup();
      create.mockResolvedValue(response);
      await expect(
        provider.transcribe({
          buffer: Buffer.from('image'),
          fileName: 'quote.png',
          mimeType: 'image/png',
          inputHash: 'hash',
        }),
      ).resolves.toMatchObject({
        status,
        failureCode: code,
      });
    },
  );
});
