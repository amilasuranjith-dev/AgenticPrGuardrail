import { describe, expect, it } from 'vitest';
import { checksumOf, crc32 } from '../../../src/core/secrets/checksum.js';
import { looksRandom } from '../../../src/core/secrets/entropy.js';
import { SECRET_TYPES } from '../../../src/core/secrets/patterns.js';
import { SECRET_RULES } from '../../../src/core/rules/secret_rules.js';
import { LONG_LINE, scanText } from '../../../src/core/secrets/scanner.js';
import { awsKey, filler, PROVIDER_SECRETS } from '../../support/fake_secrets.js';

const rules = (text: string): string[] => scanText(text).map((match) => match.ruleId);

describe('provider patterns', () => {
  it.each(PROVIDER_SECRETS)('finds $ruleId and not the near match', ({ ruleId, value, near }) => {
    const text = `const value = "${value}";`;
    const [match, ...others] = scanText(text);
    expect(others).toEqual([]);
    expect(match?.ruleId).toBe(ruleId);
    expect(text.slice(match?.start, match?.end)).toBe(value);
    expect(rules(`const value = "${near}";`)).not.toContain(ruleId);
  });

  it('finds a database password, an Azure key, a Slack webhook and an AWS secret', () => {
    const azure = `AccountKey=${filler(86).replace(/[^A-Za-z0-9]/g, 'a')}==`;
    const hook = ['https://hooks.slack', '.com/services/T0AB12CD3/B0EF45GH6/', filler(24)].join('');
    expect(rules(['postgres://app:', filler(16), '@db.internal/x'].join(''))).toEqual(['GR_SECRET_DATABASE_URL']);
    expect(rules(azure)).toEqual(['GR_SECRET_AZURE_STORAGE_KEY']);
    expect(rules(hook)).toEqual(['GR_SECRET_SLACK_WEBHOOK']);
    expect(rules(`aws_secret_access_key = "${filler(40)}"`)).toEqual(['GR_SECRET_AWS_SECRET_KEY']);
  });

  it('has a report rule for every secret type', () => {
    expect(Object.keys(SECRET_RULES).sort()).toEqual(Object.keys(SECRET_TYPES).sort());
  });
});

describe('private keys', () => {
  const begin = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
  const end = ['-----END ', 'RSA PRIVATE KEY-----'].join('');

  it('covers the whole block once', () => {
    const block = [begin, filler(64), filler(64), end].join('\n');
    const matches = scanText(`a\n${block}\nb`);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ ruleId: 'GR_SECRET_PRIVATE_KEY', line: 2, start: 2 });
    expect(matches[0]?.end).toBe(2 + block.length);
  });

  it('covers a block with no end marker and ignores a header alone', () => {
    expect(rules([begin, filler(64), 'const x = 1;'].join('\n'))).toEqual(['GR_SECRET_PRIVATE_KEY']);
    expect(rules(`const HEADER = "${begin}";`)).toEqual([]);
  });
});

describe('checksum', () => {
  it('uses the standard CRC32', () => {
    expect(crc32('123456789')).toBe(0xcbf43926);
    expect(checksumOf('')).toBe('000000');
  });

  it('drops a token with a wrong checksum', () => {
    const token = PROVIDER_SECRETS.find((item) => item.ruleId === 'GR_SECRET_GITHUB_TOKEN')?.value ?? '';
    const last = token.endsWith('0') ? '1' : '0';
    expect(rules(token)).toEqual(['GR_SECRET_GITHUB_TOKEN']);
    expect(rules(token.slice(0, -1) + last)).toEqual([]);
  });
});

describe('entropy and allow list', () => {
  it('applies the hex and base64 limits', () => {
    expect(looksRandom('0123456789abcdef0123')).toBe(true);
    expect(looksRandom('00000000001111111111')).toBe(false);
    expect(looksRandom(filler(32))).toBe(true);
    expect(looksRandom('abcdabcdabcdabcdabcdabcd')).toBe(false);
    expect(looksRandom(filler(19))).toBe(false);
  });

  it('finds a random value assigned to a secret name', () => {
    const [match] = scanText(`const apiKey = "${filler(32)}";`);
    expect(match).toMatchObject({ ruleId: 'GR_SECRET_GENERIC', name: 'apiKey' });
  });

  it.each([
    'const token = "aaaaaaaaaaaaaaaaaaaaaaaaaaaa";',
    'const password = process.env.DATABASE_PASSWORD;',
    'const secret = loadSecretFromTheVaultService();',
    'postgres://user:password@localhost/db',
    'postgres://user:${DB_PASSWORD}@localhost/db',
    ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join(''),
  ])('ignores %s', (text) => {
    expect(rules(text)).toEqual([]);
  });
});

describe('long lines', () => {
  it.each([LONG_LINE - 10, 4000 - 10, 3 * LONG_LINE])('finds secrets around offset %i', (offset) => {
    const url = ['redis://app:', filler(24), '@cache'].join('');
    const padding = `${' '.repeat(offset)}`;
    expect(rules(`${padding}${awsKey}`)).toEqual(['GR_SECRET_AWS_ACCESS_KEY']);
    expect(rules(`${padding}${url}${padding}`)).toEqual(['GR_SECRET_DATABASE_URL']);
  });

  it('covers the whole line when it has more than 100 matches', () => {
    const line = `${awsKey} `.repeat(150);
    const matches = scanText(line);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ start: 0, end: line.length, bulk: true });
  });
});
