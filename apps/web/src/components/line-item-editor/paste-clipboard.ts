export async function readClipboardPasteText(
  eventText: string,
  fallback: () => Promise<string>,
): Promise<string> {
  if (eventText) return eventText;
  try {
    return await fallback();
  } catch {
    return '';
  }
}
