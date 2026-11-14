const RETURN_BASE = 'https://return.invalid';

export function safeReturnTo(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.startsWith('//')) return '/app';
  try {
    const parsed = new URL(value, RETURN_BASE);
    if (parsed.origin !== RETURN_BASE || parsed.username || parsed.password) return '/app';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/app';
  }
}
