import type { Finding } from '../../src/domain/types.js';

const base: Finding = {
  schema_version: '1.0',
  finding_id: 'F0000000000000001',
  fingerprint: 'a'.repeat(64),
  rule_id: 'GR_TEST_RULE',
  title: 'A test finding',
  category: 'idor',
  cwe: [],
  severity: 'high',
  confidence: 0.92,
  confidence_band: 'high',
  origin: 'hybrid',
  analyzers: [{ name: 'ast_analyzer', version: '1' }],
  verdict: 'confirmed',
  disposition: 'blocking',
  status: 'open',
  location: { path: 'src/a.ts', start_line: 1, end_line: 1, side: 'RIGHT', symbol: null, in_diff: true },
  evidence: [],
  message: 'A message that is long enough.',
  remediation: { summary: 'Fix the problem.', example_before: null, example_after: null, auto_applicable: false },
  suppression: null,
  run: {
    run_id: 'run',
    base_sha: '0'.repeat(40),
    head_sha: '1'.repeat(40),
    policy_hash: '2'.repeat(64),
    model_alias: null,
    prompt_version: null,
  },
  created_at_ms: 0,
};

/** A finding that may block. The domain tests change what they are about. */
export const finding = (changes: Partial<Finding> = {}): Finding => ({ ...base, ...changes });
