import { err, ok, type Result } from '../../domain/result.js';
import { scanText, type SecretMatch } from '../secrets/scanner.js';

export type Scan = (text: string) => readonly SecretMatch[];

export interface ScanFailure {
  readonly message: string;
}

const MAX_DEPTH = 40;

export function containsSecret(text: string, scan: Scan = scanText): boolean {
  return scan(text).length > 0;
}

/** Every string in a JSON value, including keys and JSON documents nested inside strings. */
export function decodedStrings(value: unknown, into: string[] = [], depth = 0): string[] {
  if (depth > MAX_DEPTH) throw new Error('payload is nested too deeply');
  if (typeof value === 'string') {
    into.push(value);
    const first = value.trimStart()[0];
    if (first === '{' || first === '[') {
      let nested: unknown;
      try {
        nested = JSON.parse(value);
      } catch {
        return into;
      }
      decodedStrings(nested, into, depth + 1);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) decodedStrings(item, into, depth + 1);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      into.push(key);
      decodedStrings(item, into, depth + 1);
    }
  }
  return into;
}

/** Looks at the raw bytes and at every decoded string, so escaping cannot hide a secret. */
export function secondScan(body: Uint8Array, scan: Scan = scanText): Result<readonly string[], ScanFailure> {
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(body);
  if (containsSecret(raw, scan)) return err({ message: 'a secret was found in the payload' });
  const strings = decodedStrings(JSON.parse(raw));
  if (strings.some((text) => containsSecret(text, scan))) {
    return err({ message: 'a secret was found in a decoded string' });
  }
  return ok(strings);
}
