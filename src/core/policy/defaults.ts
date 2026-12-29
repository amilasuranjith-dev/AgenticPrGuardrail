import type { Policy } from '../../domain/types.js';

export const POLICY_FILE = '.guardrail.yml';
export const DEFAULT_POLICY_SOURCE = 'built-in defaults';

export const DEFAULT_CONFIDENCE = { blocking: 0.8, inline: 0.6, summary: 0.4 } as const;

export const DEFAULT_POLICY: Policy = {
  version: 1,
  review: { strict: false, fail_on_degraded: false, ignore_paths: [], sensitive_paths: [] },
  confidence: { ...DEFAULT_CONFIDENCE },
  budget: { max_cost_usd: 0.15, max_input_tokens: 100_000, max_output_tokens: 10_000, max_sessions: 8 },
  privacy: { allow_external_egress: false, never_send_paths: [] },
  llm: { provider: 'none' },
};

/** Written by `guardrail init`. */
export const STARTER_POLICY = `# Review policy. Check it with: guardrail config check
version: 1

review:
  ignore_paths: []
  sensitive_paths: [".github/workflows/**"]

# Layer rules are off until you define layers, for example:
# layers:
#   domain:
#     paths: ["src/domain/**"]
#     allow: []
#   app:
#     paths: ["src/app/**"]
#     allow: [domain]

privacy:
  allow_external_egress: false

llm:
  provider: none
`;
