import { readClipboardPasteText } from './paste-clipboard';

describe('clipboard paste event payload', () => {
  it('uses the capture event text and never asks the async clipboard API', async () => {
    const fallback = jest.fn(async () => 'stale navigator value');

    await expect(readClipboardPasteText('A\t2\tpcs', fallback)).resolves.toBe('A\t2\tpcs');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('uses the navigator fallback only when no event text exists', async () => {
    const fallback = jest.fn(async () => 'keyboard value');

    await expect(readClipboardPasteText('', fallback)).resolves.toBe('keyboard value');
    expect(fallback).toHaveBeenCalledTimes(1);
  });
});
