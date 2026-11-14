import { stripHtmlComments } from './manual-markdown';

describe('BUG-195 help manual rendering', () => {
  it('removes the maintainer SYNC directive that leaked into the body', () => {
    const source = [
      '<!-- SYNC: When updating this file, also update MANUAL.en.md and MANUAL.he.md -->',
      '# Toplegen Manual',
      '',
      'First paragraph.',
    ].join('\n');

    const stripped = stripHtmlComments(source);

    expect(stripped).not.toContain('SYNC');
    expect(stripped).not.toContain('<!--');
    expect(stripped.startsWith('# Toplegen Manual')).toBe(true);
  });

  it('removes a multi-line comment without eating the surrounding text', () => {
    const source = [
      '# Heading',
      '<!-- Languages:',
      '     ru, en, he -->',
      'Body stays.',
    ].join('\n');

    const stripped = stripHtmlComments(source);

    expect(stripped).toBe('# Heading\nBody stays.');
  });

  it('leaves ordinary markdown untouched', () => {
    const source = '# Heading\n\nText with a < b comparison.';

    expect(stripHtmlComments(source)).toBe(source);
  });
});
