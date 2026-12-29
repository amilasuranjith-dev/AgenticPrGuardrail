import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SecretRedactor } from '../../src/core/secrets/redactor.js';
import { PROVIDER_SECRETS } from '../support/fake_secrets.js';

const canary = fc.constantFrom(...PROVIDER_SECRETS.map((item) => item.value));
const noise = fc.array(
  fc.constantFrom('a', ' ', '\n', '\r\n', '"', '=', ':', ';', '(', '/', '// ', 'token', 'const x', '\u00e9'),
  { maxLength: 60 },
);

describe('redactor fuzz', () => {
  it('removes canaries at random positions and keeps the line count', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(noise, canary), { minLength: 1, maxLength: 5 }), noise, (parts, tail) => {
        // Spaces keep each canary a separate token.
        const text = parts.map(([before, secret]) => `${before.join('')} ${secret} `).join('') + tail.join('');
        const result = new SecretRedactor().redact({ text, origin: 'fuzz' });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        for (const [, secret] of parts) expect(result.value.text).not.toContain(secret);
        expect(result.value.text.split('\n')).toHaveLength(text.split('\n').length);
      }),
      { numRuns: 500 },
    );
  });

  it('never throws on random text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 2000 }), (text) => {
        expect(() => new SecretRedactor().redact({ text, origin: 'fuzz' })).not.toThrow();
      }),
    );
  });
});
