export function timestampInsertionText(value: string, offset: number, timestamp: string): string {
  const safeOffset = Math.max(0, Math.min(offset, value.length));
  const atLineStart = safeOffset === 0 || value[safeOffset - 1] === '\n';
  return `${atLineStart ? '' : '\n'}${timestamp}`;
}
