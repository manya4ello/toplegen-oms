/** Return the original permitted help destination; rejected labels stay text. */
export function getSafeHelpLinkHref(href: string): string | null {
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(href)) return null;

  if (href.startsWith('/') && !href.startsWith('//')) return href;
  if (!/^https?:\/\//i.test(href)) return null;

  try {
    const url = new URL(href);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname
      ? href
      : null;
  } catch {
    return null;
  }
}
