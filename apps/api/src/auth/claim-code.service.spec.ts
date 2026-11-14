import { NotFoundException } from '@nestjs/common';
import { ClaimCodeService } from './claim-code.service';

describe('ClaimCodeService', () => {
  let service: ClaimCodeService;

  beforeEach(() => {
    service = new ClaimCodeService();
  });

  it('issues a unique high-entropy code per call', () => {
    const a = service.issue('token-a');
    const b = service.issue('token-b');
    expect(a).not.toBe(b);
    expect(a).toHaveLength(64); // 32 bytes hex
    expect(/^[0-9a-f]+$/.test(a)).toBe(true);
  });

  it('exchanges a valid code for the original token exactly once', () => {
    const code = service.issue('jwt-payload');
    expect(service.consume(code)).toBe('jwt-payload');
    expect(() => service.consume(code)).toThrow(NotFoundException);
  });

  it('rejects unknown codes', () => {
    expect(() => service.consume('does-not-exist')).toThrow(NotFoundException);
  });

  it('rejects expired codes', () => {
    const realNow = Date.now;
    Date.now = () => 1_000_000;
    const code = service.issue('jwt-payload');
    Date.now = () => 1_000_000 + 60_001;
    try {
      expect(() => service.consume(code)).toThrow(NotFoundException);
    } finally {
      Date.now = realNow;
    }
  });

  it('does not leak issued tokens between codes', () => {
    const code1 = service.issue('token-1');
    service.issue('token-2');
    expect(service.consume(code1)).toBe('token-1');
  });
});
