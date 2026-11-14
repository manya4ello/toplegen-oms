/** Paths that may be called without a session cookie (public endpoints). */
const PUBLIC_PATH_PREFIXES = ['users/invite/'];
const PUBLIC_PATHS = new Set(['landing/ask']);

export function isPublicPath(path: string): boolean {
  return PUBLIC_PATHS.has(path) || PUBLIC_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}
