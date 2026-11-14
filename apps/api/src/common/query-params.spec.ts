import { BadRequestException } from '@nestjs/common';
import { parseBooleanQueryParam } from './query-params';

describe('parseBooleanQueryParam', () => {
  it('accepts canonical boolean query values and rejects ambiguous input', () => {
    expect(parseBooleanQueryParam(undefined, 'includeVoided')).toBeUndefined();
    expect(parseBooleanQueryParam('true', 'includeVoided')).toBe(true);
    expect(parseBooleanQueryParam('false', 'includeVoided')).toBe(false);
    expect(() => parseBooleanQueryParam('1', 'includeVoided')).toThrow(
      BadRequestException,
    );
  });
});
