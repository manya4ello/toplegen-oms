import bcrypt from 'bcryptjs';
import { verifyPassword } from './auth.seed';

// Public synthetic credential, prepared once at cost 12; never an account hash.
const DUMMY_PASSWORD_HASH =
  '$2b$12$7wx39d.6QH9pwj2x0xj3dupMTymcxENqD0LunsGiVrM9o6yCD9WYq';

/** Login only (tenant, portal, internal): complete bcrypt work for ineligible or legacy failures. */
export function verifyLoginPassword(
  password: unknown,
  storedHash?: string | null,
): boolean {
  if (typeof password !== 'string' || !storedHash) {
    // Malformed HTTP bodies need work, never string coercion for authentication.
    bcrypt.compareSync(typeof password === 'string' ? password : '', DUMMY_PASSWORD_HASH);
    return false;
  }

  const bcryptPrefix = storedHash.startsWith('$2b$') || storedHash.startsWith('$2a$');
  // A prefix alone does not prove work: compareSync cheaply rejects short
  // hashes and can throw for malformed salts/rounds. Genuine supported hashes
  // keep their original cost, including costs above the negative-work floor.
  const bcryptHash = /^\$2[ab]\$(0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/.exec(storedHash);
  let matched = false;
  let completedRounds = 0;
  if (!bcryptPrefix || bcryptHash) {
    try {
      matched = verifyPassword(password, storedHash);
      if (bcryptHash) completedRounds = Number(bcryptHash[1]);
    } catch {
      // A failed/throwing verification has not completed credential work.
      // Treat it as a refusal and finish synthetic work before returning.
    }
  }
  if (!matched && completedRounds < 12) {
    bcrypt.compareSync(password, DUMMY_PASSWORD_HASH);
  }
  return matched;
}
