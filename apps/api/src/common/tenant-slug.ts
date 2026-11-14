const TENANT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

const RESERVED_TENANT_SLUGS = new Set([
  'portal', 'internal', 'www', 'api', 'app', 'admin', 'mail', 'email',
  'smtp', 'imap', 'ftp', 'ssh', 'dns', 'ns1', 'ns2', 'cdn', 'static',
  'assets', 'media', 'img', 'images', 'docs', 'help', 'support',
  'billing', 'pay', 'status', 'health', 'monitor', 'test', 'staging',
  'dev', 'demo', 'sandbox', 'localhost', 'toplegen', 'register',
  'login', 'signup', 'auth', 'oauth', 'sso', 'webhook', 'webhooks',
]);

export function tenantSlugValidationError(slug: string): string | null {
  if (!TENANT_SLUG_PATTERN.test(slug)) {
    return 'Slug must be 3-30 lowercase letters, digits, or hyphens without a leading/trailing hyphen';
  }
  if (RESERVED_TENANT_SLUGS.has(slug)) {
    return 'This slug is reserved. Choose another.';
  }
  return null;
}
