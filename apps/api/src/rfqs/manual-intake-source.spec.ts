import { manualIntakeSource } from './rfqs.service';
import { MANUAL_RFQ_SOURCE_CHANNELS } from './rfqs.types';

describe('BUG-208 the channel an operator picks is the channel that is recorded', () => {
  it('records an emailed request as email, not as a phone lead', () => {
    expect(manualIntakeSource('email')).toEqual({
      sourceType: 'email',
      sourceChannel: 'email:manual-intake',
      label: 'Email intake',
    });
  });

  it('records every channel the form offers', () => {
    for (const channel of MANUAL_RFQ_SOURCE_CHANNELS) {
      expect(manualIntakeSource(channel).sourceType).toBe(channel);
    }
  });

  it('keeps phone as the meaning of an existing client that sends nothing', () => {
    // The endpoint has always meant phone intake; older clients must not break.
    expect(manualIntakeSource(undefined).sourceType).toBe('phone');
    expect(manualIntakeSource(null).sourceType).toBe('phone');
  });

  it('refuses to trust an unknown channel rather than storing it', () => {
    // Anything outside the offered set falls back instead of reaching the
    // capture record, where sourceType is a constrained vocabulary.
    expect(manualIntakeSource('carrier-pigeon').sourceType).toBe('phone');
    expect(manualIntakeSource('mcp').sourceType).toBe('phone');
    expect(manualIntakeSource(42).sourceType).toBe('phone');
  });

  it('always names the intake, because the label is required downstream', () => {
    for (const channel of [...MANUAL_RFQ_SOURCE_CHANNELS, 'nonsense']) {
      expect(manualIntakeSource(channel).label).toBeTruthy();
    }
  });
});
