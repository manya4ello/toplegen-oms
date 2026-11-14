import { phoneDigits, phoneLookupForms } from './phone-lookup';

describe('phone lookup forms', () => {
  it('reduces typed numbers to digits', () => {
    expect(phoneDigits('+972 (50) 123-45-67')).toBe('972501234567');
    expect(phoneDigits('00972501234567')).toBe('972501234567');
    expect(phoneDigits('972501234567@s.whatsapp.net')).toBe('972501234567');
  });

  it('refuses what cannot be one number', () => {
    expect(phoneDigits('')).toBeNull();
    expect(phoneDigits('1234567')).toBeNull();
    expect(phoneDigits('050-1234567, 03-9876543')).toBeNull();
    expect(phoneDigits(undefined)).toBeNull();
    expect(phoneLookupForms('call me', 'IL')).toEqual([]);
  });

  it('treats every national spelling in the company country as one number', () => {
    const expected = ['0501234567', '501234567', '972501234567', '9720501234567'];
    for (const spelling of ['+972501234567', '972-50-1234567', '050-123-4567', '+972 (0) 50 1234567']) {
      expect(phoneLookupForms(spelling, 'il').sort()).toEqual(expected.sort());
    }
  });

  it('matches digit for digit when the country has no known dialing rule', () => {
    expect(phoneLookupForms('050-123-4567', 'XX')).toEqual(['0501234567']);
    expect(phoneLookupForms('050-123-4567', null)).toEqual(['0501234567']);
  });

  it('does not turn a foreign number into a local one', () => {
    expect(phoneLookupForms('+1 212 555 1234', 'IL')).toEqual(['12125551234']);
  });
});
