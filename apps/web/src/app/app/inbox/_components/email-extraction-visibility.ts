export function canShowEmailExtraction(
  sourceType: string,
  direction: string,
  canRead: boolean,
): boolean {
  return (
    canRead && sourceType.toLowerCase() === "email" && direction === "incoming"
  );
}
