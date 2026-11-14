import { autoGrowHeight } from './auto-grow-height';

const LINE = 20;

function grow(scrollHeight: number, minRows = 3, maxRows = 16) {
  return autoGrowHeight({ scrollHeight, lineHeight: LINE, minRows, maxRows });
}

describe('BUG-213 a note field as tall as the note', () => {
  it('keeps a floor so an empty field is not a slit', () => {
    expect(grow(0)).toEqual({ height: 60, overflowY: 'hidden' });
  });

  it('grows with the content', () => {
    // The reported case: a note of a dozen lines shown two at a time.
    expect(grow(LINE * 12).height).toBe(240);
    expect(grow(LINE * 12).overflowY).toBe('hidden');
  });

  it('stops at the ceiling instead of pushing the save button away', () => {
    const result = grow(LINE * 60);

    expect(result.height).toBe(LINE * 16);
    expect(result.overflowY).toBe('auto');
  });

  it('does not scroll while it still has room', () => {
    // A box that scrolls before it is full is the defect being replaced.
    expect(grow(LINE * 16).overflowY).toBe('hidden');
    expect(grow(LINE * 16 + 1).overflowY).toBe('auto');
  });

  it('survives a line height the browser could not resolve', () => {
    // Otherwise the field collapses to nothing, which is worse than two lines.
    const result = autoGrowHeight({
      scrollHeight: 100,
      lineHeight: Number.NaN,
      minRows: 3,
      maxRows: 16,
    });

    expect(result.height).toBeGreaterThan(0);
  });

  it('never lets a ceiling fall below the floor', () => {
    const result = grow(LINE * 10, 5, 2);

    expect(result.height).toBe(LINE * 5);
  });
});
