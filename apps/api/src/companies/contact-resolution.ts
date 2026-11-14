import type { CompanyContact } from './companies.types';

export type ExactContactResolution =
  | { status: 'omitted'; contact: null; matches: [] }
  | { status: 'exact'; contact: CompanyContact; matches: [CompanyContact] }
  | { status: 'not_found'; contact: null; matches: [] }
  | { status: 'ambiguous'; contact: null; matches: CompanyContact[] };

export interface ContactReference {
  id?: string;
  name?: string;
  email?: string;
}

function normalize(value: string | undefined): string | undefined {
  return value?.trim().toLocaleLowerCase() || undefined;
}

/** Resolve only exact contact fields; fuzzy contact guesses must stay review-only. */
export function resolveExactContact(
  contacts: CompanyContact[],
  reference: ContactReference,
): ExactContactResolution {
  const id = reference.id?.trim() || undefined;
  const name = normalize(reference.name);
  const email = normalize(reference.email);
  if (!id && !name && !email) {
    return { status: 'omitted', contact: null, matches: [] };
  }

  const matches = contacts.filter((contact) => {
    if (id && contact.id !== id) return false;
    if (name && normalize(contact.fullName) !== name) return false;
    if (email && normalize(contact.email) !== email) return false;
    return true;
  });
  if (matches.length === 0) {
    return { status: 'not_found', contact: null, matches: [] };
  }
  if (matches.length > 1) {
    return { status: 'ambiguous', contact: null, matches };
  }
  const contact = matches[0];
  if (!contact) {
    return { status: 'not_found', contact: null, matches: [] };
  }
  return { status: 'exact', contact, matches: [contact] };
}
