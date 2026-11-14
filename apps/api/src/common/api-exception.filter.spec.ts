import {
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExceptionFilter } from './api-exception.filter';

// Risk: an unexpected server failure leaves no trace in the server log, so it
// cannot be investigated from the request id the user sees.

function handle(exception: unknown) {
  const json = jest.fn();
  const response = { status: jest.fn(() => ({ json })) };
  const request = { method: 'POST', path: '/quotations/q-1/send' };
  const host = {
    switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
  };
  const filter = new ApiExceptionFilter({ getRequestId: () => 'req-7' } as never);
  filter.catch(exception, host as never);
  return { status: response.status, body: json.mock.calls[0][0] };
}

describe('ApiExceptionFilter', () => {
  let logged: jest.SpyInstance;
  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  it('logs an unexpected error with the request id and stack, and tells the client nothing more', () => {
    const failure = new TypeError('cannot read secretField of undefined');

    const { status, body } = handle(failure);

    expect(status).toHaveBeenCalledWith(500);
    expect(body).toEqual({ message: 'Internal server error', requestId: 'req-7' });
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('500 POST /quotations/q-1/send requestId=req-7: cannot read secretField of undefined'),
      failure.stack,
    );
  });

  it('logs a deliberate 5xx answer as well', () => {
    handle(new ServiceUnavailableException('mail provider down'));

    expect(logged).toHaveBeenCalledWith(expect.stringContaining('503 POST'), expect.any(String));
  });

  it.each([new BadRequestException('bad date'), new NotFoundException()])(
    'keeps ordinary client errors out of the error log (%s)',
    (exception) => {
      const { body } = handle(exception);

      expect(body.requestId).toBe('req-7');
      expect(logged).not.toHaveBeenCalled();
    },
  );
});
