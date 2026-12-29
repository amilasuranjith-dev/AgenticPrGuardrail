import { err, ok, type Result } from '../../domain/result.js';
import type { Redaction, RedactionError, RedactionInput, Redactor } from '../../ports/redactor.js';
import { SECRET_TYPES } from './patterns.js';
import { scanText, type SecretMatch } from './scanner.js';

/** One instance per run. The map from secret to placeholder lives only in memory. */
export class SecretRedactor implements Redactor {
  private readonly placeholders = new Map<string, string>();
  private readonly counters = new Map<string, number>();
  private readonly scan: (text: string) => SecretMatch[];

  constructor(scan: (text: string) => SecretMatch[] = scanText) {
    this.scan = scan;
  }

  redact(input: RedactionInput): Result<Redaction, RedactionError> {
    try {
      const { text } = input;
      const placeholderCounts: Record<string, number> = {};
      const parts: string[] = [];
      let done = 0;
      for (const match of this.scan(text)) {
        if (match.start < done) throw new Error('overlapping matches');
        const secret = text.slice(match.start, match.end);
        const type = SECRET_TYPES[match.ruleId];
        const newlines = secret.split('\n').length - 1;
        parts.push(text.slice(done, match.start), this.placeholder(type, secret), '\n'.repeat(newlines));
        placeholderCounts[type] = (placeholderCounts[type] ?? 0) + 1;
        done = match.end;
      }
      parts.push(text.slice(done));
      const redacted = parts.join('');
      if (this.scan(redacted).length > 0) return err({ message: 'redaction was not complete' });
      return ok({ text: redacted, placeholderCounts });
    } catch {
      // Fail closed. The message must not carry any input text.
      return err({ message: 'redaction failed' });
    }
  }

  private placeholder(type: string, secret: string): string {
    const key = secret.replaceAll('\r', '');
    const known = this.placeholders.get(key);
    if (known !== undefined) return known;
    const count = (this.counters.get(type) ?? 0) + 1;
    this.counters.set(type, count);
    const created = `<<SECRET_${type}_${count}>>`;
    this.placeholders.set(key, created);
    return created;
  }
}
