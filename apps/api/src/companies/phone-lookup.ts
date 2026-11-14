const MIN_PHONE_DIGITS = 8;
const MAX_PHONE_DIGITS = 15;

/**
 * Calling code and national trunk prefix by the company's own country. A country
 * missing here is still matched, but only digit for digit: a local spelling such
 * as 050-... is never guessed into an international number.
 */
const NATIONAL_DIALING: Readonly<Record<string, { code: string; trunk: string }>> = {
  AT: { code: '43', trunk: '0' },
  AU: { code: '61', trunk: '0' },
  BE: { code: '32', trunk: '0' },
  CH: { code: '41', trunk: '0' },
  DE: { code: '49', trunk: '0' },
  FR: { code: '33', trunk: '0' },
  GB: { code: '44', trunk: '0' },
  IL: { code: '972', trunk: '0' },
  IN: { code: '91', trunk: '0' },
  NL: { code: '31', trunk: '0' },
  NZ: { code: '64', trunk: '0' },
  RU: { code: '7', trunk: '8' },
  TR: { code: '90', trunk: '0' },
  UA: { code: '380', trunk: '0' },
  ZA: { code: '27', trunk: '0' },
};

/**
 * The matching form of a phone number. Mirrors the SQL function crm_phone_digits:
 * keep digits, drop a leading international 00, reject anything that cannot be
 * one number (too short, or two numbers typed into one field).
 */
export function phoneDigits(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/[^0-9]/g, '').replace(/^00/, '');
  return digits.length >= MIN_PHONE_DIGITS && digits.length <= MAX_PHONE_DIGITS
    ? digits
    : null;
}

/**
 * Every stored spelling that denotes the same number in the company's country:
 * 972501234567, 0501234567, 501234567 and the common +972 (0) 50... form.
 */
export function phoneLookupForms(raw: unknown, countryCode?: string | null): string[] {
  const digits = phoneDigits(raw);
  if (!digits) return [];
  const forms = new Set<string>([digits]);
  const rule = NATIONAL_DIALING[(countryCode ?? '').trim().toUpperCase()];
  if (rule) {
    let national: string | null = null;
    if (digits.startsWith(rule.code)) {
      national = digits.slice(rule.code.length);
      if (national.startsWith(rule.trunk)) national = national.slice(rule.trunk.length);
    } else if (digits.startsWith(rule.trunk)) {
      national = digits.slice(rule.trunk.length);
    }
    if (national) {
      for (const form of [
        national,
        `${rule.trunk}${national}`,
        `${rule.code}${national}`,
        `${rule.code}${rule.trunk}${national}`,
      ]) {
        if (phoneDigits(form) === form) forms.add(form);
      }
    }
  }
  return [...forms];
}
