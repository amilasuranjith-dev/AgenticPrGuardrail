const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export function crc32(text: string): number {
  let value = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) {
    value = (TABLE[(value ^ text.charCodeAt(i)) & 0xff] as number) ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

export function checksumOf(body: string): string {
  let value = crc32(body);
  let text = '';
  while (value > 0) {
    text = (BASE62[value % 62] as string) + text;
    value = Math.floor(value / 62);
  }
  return text.padStart(6, '0');
}

/** GitHub and npm tokens: a 4 character prefix, a body, then 6 check characters. */
export function hasValidChecksum(token: string): boolean {
  return checksumOf(token.slice(4, -6)) === token.slice(-6);
}
