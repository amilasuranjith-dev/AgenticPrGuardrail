import { describe, expect, it } from 'vitest';
import { SecretRedactor } from '../../../src/core/secrets/redactor.js';
import { awsKey, filler, PROVIDER_SECRETS } from '../../support/fake_secrets.js';

function redact(redactor: SecretRedactor, text: string): string {
  const result = redactor.redact({ text, origin: 'test' });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.text;
}

const other = ['AK', 'IA', 'M3N8B2V7C4X9Z5LK'].join('');

describe('SecretRedactor', () => {
  it('gives the same secret the same placeholder within one run', () => {
    const redactor = new SecretRedactor();
    expect(redact(redactor, `${awsKey} ${other} ${awsKey}`)).toBe(
      '<<SECRET_AWS_KEY_1>> <<SECRET_AWS_KEY_2>> <<SECRET_AWS_KEY_1>>',
    );
    expect(redact(redactor, other)).toBe('<<SECRET_AWS_KEY_2>>');
  });

  it('keeps the line count of a private key', () => {
    const block = [
      ['-----BEGIN ', 'PRIVATE KEY-----'].join(''),
      filler(64),
      filler(64),
      ['-----END ', 'PRIVATE KEY-----'].join(''),
    ].join('\r\n');
    const text = `before\r\n${block}\r\nafter`;
    const redacted = redact(new SecretRedactor(), text);
    expect(redacted.split('\n')).toHaveLength(text.split('\n').length);
    expect(redacted).toContain('<<SECRET_PRIVATE_KEY_1>>');
    expect(redacted).not.toContain(filler(16));
    expect(redacted.split('\n').at(-1)).toBe('after');
  });

  it('changes nothing when run twice', () => {
    const redactor = new SecretRedactor();
    const text = [
      ...PROVIDER_SECRETS.map((item) => `token_${item.ruleId} = "${item.value}"`),
      `postgres://app:${filler(18)}@db/x`,
      `aws_secret_access_key=${filler(40)}`,
    ].join('\n');
    const once = redact(redactor, text);
    expect(redact(redactor, once)).toBe(once);
    expect(redact(new SecretRedactor(), once)).toBe(once);
  });

  it('counts placeholders by type', () => {
    const result = new SecretRedactor().redact({ text: `${awsKey}\n${other}`, origin: 'test' });
    expect(result).toMatchObject({ ok: true, value: { placeholderCounts: { AWS_KEY: 2 } } });
  });

  it('fails closed and never returns the original text', () => {
    const broken = new SecretRedactor(() => {
      throw new Error(awsKey);
    });
    const result = broken.redact({ text: awsKey, origin: 'test' });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(awsKey);

    const blind = new SecretRedactor(() => [
      { ruleId: 'GR_SECRET_JWT', start: 0, end: 1, line: 1, name: null, preview: '****', checksumVerified: false, bulk: false },
    ]);
    expect(blind.redact({ text: awsKey, origin: 'test' }).ok).toBe(false);
  });
});
