/** Shannon entropy in bits per character. */
export function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / value.length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

export const MIN_GENERIC_LENGTH = 20;
export const MIN_HEX_ENTROPY = 3.0;
export const MIN_BASE64_ENTROPY = 4.2;

export function looksRandom(value: string): boolean {
  if (value.length < MIN_GENERIC_LENGTH) return false;
  const limit = /^[0-9a-fA-F]+$/.test(value) ? MIN_HEX_ENTROPY : MIN_BASE64_ENTROPY;
  return shannonEntropy(value) >= limit;
}
