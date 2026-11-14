import { SseConnectionLimitService } from './sse-connection-limit.service';

describe('SseConnectionLimitService', () => {
  describe('per-user limit', () => {
    it('accepts up to N concurrent connections for the same user', () => {
      const svc = new SseConnectionLimitService(3, 100);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      // 4th is denied
      expect(svc.acquire('t1', 'u1')).toBe(false);
    });

    it('release frees a slot for the same user', () => {
      const svc = new SseConnectionLimitService(2, 100);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      expect(svc.acquire('t1', 'u1')).toBe(false);
      svc.release('t1', 'u1');
      expect(svc.acquire('t1', 'u1')).toBe(true);
    });

    it('different users have independent quotas', () => {
      const svc = new SseConnectionLimitService(1, 100);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      expect(svc.acquire('t1', 'u1')).toBe(false);
      // u2 unaffected
      expect(svc.acquire('t1', 'u2')).toBe(true);
    });
  });

  describe('per-tenant limit', () => {
    it('rejects when tenant total exceeds the limit, even if no user is over', () => {
      const svc = new SseConnectionLimitService(100, 3);
      expect(svc.acquire('t1', 'u1')).toBe(true);
      expect(svc.acquire('t1', 'u2')).toBe(true);
      expect(svc.acquire('t1', 'u3')).toBe(true);
      // 4th any-user is denied
      expect(svc.acquire('t1', 'u4')).toBe(false);
    });

    it('different tenants are isolated', () => {
      const svc = new SseConnectionLimitService(100, 1);
      expect(svc.acquire('tA', 'uA')).toBe(true);
      expect(svc.acquire('tA', 'uB')).toBe(false);
      // tB unaffected
      expect(svc.acquire('tB', 'uA')).toBe(true);
    });
  });

  describe('release', () => {
    it('release removes the entry when the count hits 0', () => {
      const svc = new SseConnectionLimitService(5, 50);
      svc.acquire('t1', 'u1');
      svc.release('t1', 'u1');
      expect(svc.snapshot().userCounts['u1']).toBeUndefined();
      expect(svc.snapshot().tenantCounts['t1']).toBeUndefined();
    });

    it('release of an unknown key is a no-op', () => {
      const svc = new SseConnectionLimitService(5, 50);
      expect(() => svc.release('t1', 'u1')).not.toThrow();
      expect(svc.snapshot().userCounts).toEqual({});
    });

    it('release decrements without going below 0', () => {
      const svc = new SseConnectionLimitService(5, 50);
      svc.acquire('t1', 'u1');
      svc.acquire('t1', 'u1');
      svc.release('t1', 'u1');
      expect(svc.snapshot().userCounts['u1']).toBe(1);
      svc.release('t1', 'u1');
      expect(svc.snapshot().userCounts['u1']).toBeUndefined();
      svc.release('t1', 'u1');
      expect(svc.snapshot().userCounts['u1']).toBeUndefined();
    });
  });

  describe('snapshot', () => {
    it('reports per-user and per-tenant counts', () => {
      const svc = new SseConnectionLimitService(5, 50);
      svc.acquire('t1', 'u1');
      svc.acquire('t1', 'u1');
      svc.acquire('t1', 'u2');
      svc.acquire('t2', 'u3');
      const snap = svc.snapshot();
      expect(snap.userCounts).toEqual({ u1: 2, u2: 1, u3: 1 });
      expect(snap.tenantCounts).toEqual({ t1: 3, t2: 1 });
    });
  });
});
