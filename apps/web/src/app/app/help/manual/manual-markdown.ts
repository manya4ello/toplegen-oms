/**
 * Markdown sources carry maintainer directives as HTML comments (SYNC,
 * Languages). The manual renderer escapes `<` and `>`, so an unstripped
 * comment reached the reader as visible body text (BUG-195).
 */
export function stripHtmlComments(md: string): string {
  return md.replace(/<!--[\s\S]*?-->[^\S\n]*\n?/g, "");
}
