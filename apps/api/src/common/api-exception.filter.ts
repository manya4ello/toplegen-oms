import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { RequestContextService } from './request-context.service';

@Catch()
@Injectable()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  constructor(private readonly requestContext: RequestContextService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const requestId = this.requestContext.getRequestId();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    // The client only gets a generic message, so a server failure is
    // investigable only from this line. The path is logged without the query
    // string, which may carry tokens or personal data.
    if (status >= 500) {
      const request = ctx.getRequest<Request>();
      const reason = exception instanceof Error ? exception.message : String(exception);
      this.logger.error(
        `${status} ${request.method} ${request.path} requestId=${requestId ?? '-'}: ${reason}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }
    const payload =
      exception instanceof HttpException
        ? exception.getResponse()
        : { message: 'Internal server error' };
    const body =
      typeof payload === 'string'
        ? { message: payload }
        : { ...(payload as Record<string, unknown>) };

    if (!body.message) {
      body.message = status === 500 ? 'Internal server error' : 'Request failed';
    }

    response.status(status).json({
      ...body,
      ...(requestId ? { requestId } : {}),
    });
  }
}
