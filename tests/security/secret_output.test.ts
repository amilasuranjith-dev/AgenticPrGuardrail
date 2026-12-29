import { describe, expect, it } from 'vitest';
import { JsonReporter } from '../../src/adapters/reporters/json.js';
import { formatTerminal } from '../../src/adapters/reporters/terminal.js';
import { analyzeSecrets } from '../../src/core/analyzers/secret_analyzer.js';
import { scanText } from '../../src/core/secrets/scanner.js';
import { validateFinding } from '../../src/generated/validators.js';
import type { RunReport } from '../../src/ports/reporter.js';
import { awsKey, filler, PROVIDER_SECRETS } from '../support/fake_secrets.js';

const MB = 1024 * 1024;
const flood = (unit: string): string => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);

const HOSTILE: ReadonlyArray<[string, string]> = [
  ['jwt-prefix-flood', flood(['ey', 'J'].join(''))],
  ['jwt-dot-flood', flood(['ey', 'JhbGciOi.'].join(''))],
  ['jwt-short-dot-flood', flood(['ey', 'J.'].join(''))],
  ['keyword-flood', flood('secret')],
  ['assignment-flood', flood('token=')],
  ['spaced-keyword-flood', flood('password: ')],
  ['repeat-a', flood('a')],
  ['openai-prefix-flood', flood('sk-')],
  ['aws-key-flood', flood(`${awsKey} `)],
  ['url-flood', flood('redis://a:')],
  ['pem-flood', flood(['-----BEGIN ', 'PRIVATE KEY-----'].join(''))],
  ['dots', flood('.')],
  ['spaces', flood(' ')],
];

describe('hostile input', () => {
  it.each(HOSTILE)('scans 1 MB of %s in under 100 ms', (_name, line) => {
    // The best of three runs removes pauses that are not caused by the scanner.
    const times = [1, 2, 3].map(() => {
      const start = performance.now();
      scanText(line);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(100);
  });
});

describe('secret output', () => {
  const password = filler(18);
  const secrets = [...PROVIDER_SECRETS.map((item) => item.value), password];
  const lines = [
    ...PROVIDER_SECRETS.map((item, index) => `const value${index} = "${item.value}";`),
    `url = postgres://app:${password}@db/x`,
    `${awsKey}: "${PROVIDER_SECRETS[2]?.value}"`,
  ];
  const sha = 'a'.repeat(40);
  const findings = analyzeSecrets({
    blocks: [{ path: 'src/config.ts', startLine: 1, lines }],
    nowMs: 1,
    run: { run_id: 'r', base_sha: sha, head_sha: sha, policy_hash: 'b'.repeat(64), model_alias: null, prompt_version: null },
  });
  const report: RunReport = {
    runId: 'r', baseSha: sha, headSha: sha, findings, filesChanged: 1, filesChecked: 1,
    skipped: [], durationMs: 1, modelUsed: false, policySource: 'built-in defaults', notes: [], degraded: [],
  };

  it('gives valid findings for every secret', () => {
    expect(findings.length).toBeGreaterThanOrEqual(secrets.length);
    for (const finding of findings) expect(validateFinding(finding)).toMatchObject({ ok: true });
  });

  it('shows at most 4 characters in previews', () => {
    for (const match of scanText(lines.join('\n'))) expect(match.preview).toMatch(/^.{0,4}\*{4}$/);
  });

  it('keeps every secret out of the JSON and terminal reports', async () => {
    let json = '';
    await new JsonReporter((text) => (json += text)).report(report);
    for (const output of [json, formatTerminal(report)]) {
      for (const secret of secrets) {
        // No more than the 4 shown characters may appear.
        expect(output).not.toContain(secret.slice(0, 5));
      }
    }
  });
});
