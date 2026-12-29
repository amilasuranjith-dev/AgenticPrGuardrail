// Every value is built at run time, so no file in the repository holds a token shape.
import { checksumOf } from '../../src/core/secrets/checksum.js';

const ALPHABET = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vWxYzCiDoFyHqIuKwMbOgPcRnTeVsXlZj1A';

export function filler(length: number): string {
  return ALPHABET.repeat(Math.ceil(length / ALPHABET.length)).slice(0, length);
}

export const awsKey = ['AK', 'IA', 'Q7RT2WLM9XKP4VBN'].join('');

const checked = (prefix: string): string => prefix + filler(30) + checksumOf(filler(30));

export const PROVIDER_SECRETS: ReadonlyArray<{ ruleId: string; value: string; near: string }> = [
  { ruleId: 'GR_SECRET_AWS_ACCESS_KEY', value: awsKey, near: awsKey.slice(0, -1) },
  { ruleId: 'GR_SECRET_GCP_API_KEY', value: ['AI', 'za', filler(35)].join(''), near: ['AI', 'za', filler(34)].join('') },
  { ruleId: 'GR_SECRET_GITHUB_TOKEN', value: checked(['gh', 'p_'].join('')), near: `${['gh', 'p_'].join('')}${filler(36)}` },
  { ruleId: 'GR_SECRET_GITLAB_TOKEN', value: ['glp', 'at-', filler(20)].join(''), near: ['glp', 'at-', filler(19)].join('') },
  { ruleId: 'GR_SECRET_SLACK_TOKEN', value: ['xo', 'xb-', filler(24)].join(''), near: ['xo', 'xz-', filler(24)].join('') },
  { ruleId: 'GR_SECRET_STRIPE_KEY', value: ['sk_', 'live_', filler(24)].join(''), near: ['sk_', 'test_', filler(24)].join('') },
  { ruleId: 'GR_SECRET_ANTHROPIC_KEY', value: ['sk-', 'ant-', filler(40)].join(''), near: ['sk-', 'ant-', filler(20)].join('') },
  { ruleId: 'GR_SECRET_OPENAI_KEY', value: ['sk-', 'proj-', filler(48)].join(''), near: ['sk-', 'proj-', filler(20)].join('') },
  { ruleId: 'GR_SECRET_NPM_TOKEN', value: checked(['np', 'm_'].join('')), near: `${['np', 'm_'].join('')}${filler(36)}` },
  { ruleId: 'GR_SECRET_PYPI_TOKEN', value: ['py', 'pi-AgEIcHlwaS5vcmc', filler(60)].join(''), near: ['py', 'pi-', filler(60)].join('') },
  {
    ruleId: 'GR_SECRET_JWT',
    value: [`ey${'J'}${filler(20)}`, `ey${'J'}${filler(30)}`, filler(43)].join('.'),
    near: [`ey${'J'}${filler(20)}`, filler(30), filler(43)].join('.'),
  },
];
