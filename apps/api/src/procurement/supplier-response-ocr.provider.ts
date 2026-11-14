import { ForbiddenException, Injectable } from '@nestjs/common';
import type OpenAI from 'openai';
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  AuthenticationError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from 'openai';
import { AiClientFactory } from '../ai/ai-client.factory';
import {
  SUPPLIER_EVIDENCE_MAX_TEXT_CHARS,
  type SupplierOcrOutcome,
  type SupplierOcrRequest,
} from './supplier-response-evidence.types';

const OCR_PROMPT = [
  'Faithfully transcribe this supplier quotation evidence.',
  'Preserve SKU, quantity, unit, currency, unit price, MOQ, order multiple, lead time, validity and table structure.',
  'Mark unreadable spans explicitly as [unreadable].',
  'Do not infer, normalize, calculate or add commercial facts.',
].join(' ');

const OCR_PROVIDER_TIMEOUT_MS = 120_000;

export abstract class SupplierResponseOcrProvider {
  abstract getConfiguration(): Promise<
    | { status: 'available'; provider: string; model: string }
    | { status: 'needs_manual'; failureCode: string; failureDetail: string }
  >;
  abstract transcribe(request: SupplierOcrRequest): Promise<SupplierOcrOutcome>;
}

@Injectable()
export class OpenAiSupplierResponseOcrProvider extends SupplierResponseOcrProvider {
  constructor(
    private readonly aiClientFactory: AiClientFactory,
  ) {
    super();
  }

  async getConfiguration(): Promise<
    | { status: 'available'; provider: string; model: string }
    | { status: 'needs_manual'; failureCode: string; failureDetail: string }
  > {
    try {
      const config = await this.aiClientFactory.getTenantAiConfig('structured_extraction');
      return {
        status: 'available',
        provider: config.providerCode,
        model: config.model,
      };
    } catch (error) {
      return {
        status: 'needs_manual',
        failureCode: 'AI_UNAVAILABLE',
        failureDetail:
          error instanceof ForbiddenException
            ? 'Tenant AI is disabled or not configured'
            : 'Tenant AI configuration could not be loaded',
      };
    }
  }

  async transcribe(request: SupplierOcrRequest): Promise<SupplierOcrOutcome> {
    try {
      if (
        !['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(
          request.mimeType,
        )
      ) {
        return {
          status: 'needs_manual',
          failureCode: 'OCR_UNSUPPORTED_MEDIA_TYPE',
          failureDetail: `OCR provider does not support ${request.mimeType}`,
        };
      }
      const availability = await this.getConfiguration();
      if (availability.status === 'needs_manual') return availability;
      const client = await this.aiClientFactory.getClient('structured_extraction');
      const response = await client.responses.create(
        {
          model: availability.model,
          input: [
            {
              role: 'user',
              content:
                request.mimeType === 'application/pdf'
                  ? [
                      this.pdfInput(request),
                      { type: 'input_text', text: OCR_PROMPT },
                    ]
                  : [
                      { type: 'input_text', text: OCR_PROMPT },
                      {
                        type: 'input_image',
                        image_url: `data:${request.mimeType};base64,${request.buffer.toString('base64')}`,
                        detail: 'high',
                      },
                    ],
            },
          ],
        },
        {
          maxRetries: 0,
          timeout: OCR_PROVIDER_TIMEOUT_MS,
        },
      );
      if (response.status === 'failed' || response.error) {
        return this.classifyResponseFailure(response.error?.code);
      }
      if (
        response.status !== 'completed' ||
        response.incomplete_details !== null
      ) {
        return this.classifyIncompleteResponse(
          response.incomplete_details?.reason,
        );
      }
      if (!response.id?.trim()) {
        return {
          status: 'failed',
          failureCode: 'OCR_RESPONSE_MALFORMED',
          failureDetail:
            'OCR provider completed without a durable response identity',
          retryable: false,
        };
      }
      const text = this.sanitize(response.output_text ?? '');
      if (!text) {
        return {
          status: 'needs_manual',
          failureCode: 'OCR_EMPTY_OUTPUT',
          failureDetail: 'OCR provider returned no reviewable transcription',
        };
      }
      if (text.length > SUPPLIER_EVIDENCE_MAX_TEXT_CHARS) {
        return {
          status: 'needs_manual',
          failureCode: 'OCR_TEXT_LIMIT_EXCEEDED',
          failureDetail: `OCR output exceeds ${SUPPLIER_EVIDENCE_MAX_TEXT_CHARS} characters and was not truncated`,
        };
      }
      return {
        status: 'succeeded',
        provider: 'openai',
        model: availability.model,
        responseId: response.id,
        text,
      };
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return {
          status: 'needs_manual',
          failureCode: 'AI_UNAVAILABLE',
          failureDetail: 'Tenant AI is disabled or not configured',
        };
      }
      return this.classifyProviderException(error);
    }
  }

  private classifyResponseFailure(
    code: string | undefined,
  ): SupplierOcrOutcome {
    switch (code) {
      case 'rate_limit_exceeded':
        return {
          status: 'failed',
          failureCode: 'OCR_PROVIDER_RATE_LIMITED',
          failureDetail: 'OCR provider rate limit was reached',
          retryable: true,
        };
      case 'server_error':
      case 'vector_store_timeout':
      case 'failed_to_download_image':
        return {
          status: 'failed',
          failureCode: 'OCR_PROVIDER_UNAVAILABLE',
          failureDetail: 'OCR provider reported a transient service failure',
          retryable: true,
        };
      case 'invalid_prompt':
      case 'unsupported_image_media_type':
        return {
          status: 'needs_manual',
          failureCode: 'OCR_PROVIDER_CAPABILITY_UNAVAILABLE',
          failureDetail:
            'Configured OCR model does not support the requested evidence input',
        };
      case 'image_content_policy_violation':
        return {
          status: 'needs_manual',
          failureCode: 'OCR_PROVIDER_CONTENT_REJECTED',
          failureDetail: 'OCR provider rejected the evidence content',
        };
      case 'invalid_image':
      case 'invalid_image_format':
      case 'invalid_base64_image':
      case 'invalid_image_url':
      case 'image_too_large':
      case 'image_too_small':
      case 'image_parse_error':
      case 'invalid_image_mode':
      case 'image_file_too_large':
      case 'empty_image_file':
      case 'image_file_not_found':
        return {
          status: 'needs_manual',
          failureCode: 'OCR_PROVIDER_INPUT_REJECTED',
          failureDetail: 'OCR provider rejected the evidence input',
        };
      default:
        return {
          status: 'failed',
          failureCode: 'OCR_RESPONSE_FAILED',
          failureDetail: 'OCR provider returned an unclassified failed status',
          retryable: false,
        };
    }
  }

  private classifyIncompleteResponse(
    reason: 'max_output_tokens' | 'content_filter' | undefined,
  ): SupplierOcrOutcome {
    if (reason === 'max_output_tokens') {
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_OUTPUT_LIMIT',
        failureDetail:
          'OCR provider could not complete the transcription within its output limit',
      };
    }
    if (reason === 'content_filter') {
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_CONTENT_REJECTED',
        failureDetail: 'OCR provider did not return content for this evidence',
      };
    }
    return {
      status: 'failed',
      failureCode: 'OCR_RESPONSE_INCOMPLETE',
      failureDetail:
        'OCR provider returned an unclassified incomplete response',
      retryable: false,
    };
  }

  private classifyProviderException(error: unknown): SupplierOcrOutcome {
    if (error instanceof AuthenticationError) {
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_AUTH_INVALID',
        failureDetail: 'OpenAI rejected the configured tenant credential',
      };
    }
    if (error instanceof PermissionDeniedError) {
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_ACCESS_DENIED',
        failureDetail:
          'Configured tenant credential cannot access the OCR provider capability',
      };
    }
    if (error instanceof NotFoundError) {
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_CAPABILITY_UNAVAILABLE',
        failureDetail:
          'Configured OCR provider model or capability was not found',
      };
    }
    if (
      error instanceof BadRequestError ||
      error instanceof UnprocessableEntityError
    ) {
      if (
        error.code === 'invalid_prompt' ||
        error.code === 'model_not_found' ||
        error.code === 'unsupported_image_media_type'
      ) {
        return {
          status: 'needs_manual',
          failureCode: 'OCR_PROVIDER_CAPABILITY_UNAVAILABLE',
          failureDetail:
            'Configured OCR model does not support the requested evidence input',
        };
      }
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_INPUT_REJECTED',
        failureDetail: 'OCR provider rejected the evidence input',
      };
    }
    if (error instanceof RateLimitError) {
      return {
        status: 'failed',
        failureCode: 'OCR_PROVIDER_RATE_LIMITED',
        failureDetail: 'OCR provider rate limit was reached',
        retryable: true,
      };
    }
    if (error instanceof ConflictError) {
      return {
        status: 'failed',
        failureCode: 'OCR_PROVIDER_CONFLICT',
        failureDetail: 'OCR provider reported a transient request conflict',
        retryable: true,
      };
    }
    if (error instanceof APIConnectionTimeoutError) {
      return {
        status: 'failed',
        failureCode: 'OCR_PROVIDER_TIMEOUT',
        failureDetail: 'OCR provider request exceeded its deadline',
        retryable: true,
      };
    }
    if (error instanceof APIConnectionError) {
      return {
        status: 'failed',
        failureCode: 'OCR_PROVIDER_CONNECTION_FAILED',
        failureDetail: 'OCR provider could not be reached',
        retryable: true,
      };
    }
    if (error instanceof APIError) {
      if (error.status === 408) {
        return {
          status: 'failed',
          failureCode: 'OCR_PROVIDER_TIMEOUT',
          failureDetail: 'OCR provider request exceeded its deadline',
          retryable: true,
        };
      }
      if (error.status !== undefined && error.status >= 500) {
        return {
          status: 'failed',
          failureCode: 'OCR_PROVIDER_UNAVAILABLE',
          failureDetail: 'OCR provider reported a transient service failure',
          retryable: true,
        };
      }
      return {
        status: 'needs_manual',
        failureCode: 'OCR_PROVIDER_REQUEST_REJECTED',
        failureDetail: 'OCR provider permanently rejected the request',
      };
    }
    return {
      status: 'failed',
      failureCode: 'OCR_PROVIDER_UNCLASSIFIED',
      failureDetail: 'OCR provider failed with an unclassified error',
      retryable: false,
    };
  }

  private pdfInput(
    request: SupplierOcrRequest,
  ): OpenAI.Responses.ResponseInputFile {
    return {
      type: 'input_file',
      filename: request.fileName,
      file_data: `data:application/pdf;base64,${request.buffer.toString('base64')}`,
    };
  }

  private sanitize(text: string): string {
    return text.split('\u0000').join('').replace(/\r\n/g, '\n').trim();
  }
}
