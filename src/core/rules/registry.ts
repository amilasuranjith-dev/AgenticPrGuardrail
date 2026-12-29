import type { RuleMetadata } from '../../generated/types.js';
import { ACCESS_RULES } from './access_rules.js';
import { ARCHITECTURE_RULES } from './architecture_rules.js';
import { SECRET_FIX, SECRET_MESSAGE, SECRET_RULES } from './secret_rules.js';
import { SINK_RULES, type CandidateRule } from './sink_rules.js';

const PRIOR_VERSION = '0.1.0';
const LANGUAGES = ['typescript', 'javascript', 'python'];

type Entry = Omit<RuleMetadata, 'sample_count' | 'prior_version' | 'prompt_fragment_id' | 'fixture_ids'>;

function entry(value: Entry): RuleMetadata {
  return {
    ...value,
    sample_count: 0,
    prior_version: PRIOR_VERSION,
    prompt_fragment_id: null,
    fixture_ids: { buggy: [], clean: [] },
  };
}

const secrets = Object.entries(SECRET_RULES).map(([ruleId, rule]) =>
  entry({
    rule_id: ruleId,
    category: 'secret',
    default_severity: rule.severity,
    default_mode: rule.disposition === 'blocking' ? 'enforce' : 'advisory',
    cwe: ['CWE798'],
    languages: [],
    frameworks: [],
    path: 'proven',
    prior: rule.confidence,
    hypothesis_template: null,
    title: rule.title,
    message: SECRET_MESSAGE,
    remediation: SECRET_FIX,
    lesson:
      'A secret in git stays in history after the line is deleted. Rotate it, then read it from the environment or a secret store.',
  }),
);

const architecture = Object.entries(ARCHITECTURE_RULES).map(([ruleId, rule]) =>
  entry({
    rule_id: ruleId,
    category: rule.category,
    default_severity: rule.severity,
    default_mode: rule.mode,
    cwe: [],
    languages: LANGUAGES,
    frameworks: [],
    path: 'proven',
    prior: 1,
    hypothesis_template: null,
    title: rule.title,
    message: rule.message,
    remediation: rule.remediation,
    lesson: rule.lesson,
  }),
);

const candidates = Object.entries<CandidateRule>({ ...SINK_RULES, ...ACCESS_RULES }).map(([ruleId, rule]) =>
  entry({
    rule_id: ruleId,
    category: rule.category,
    default_severity: rule.severity,
    default_mode: 'advisory',
    cwe: [rule.cwe],
    languages: LANGUAGES,
    frameworks: ruleId in ACCESS_RULES ? ['express', 'fastify', 'next', 'fastapi', 'django'] : [],
    path: 'needs_verification',
    prior: rule.prior,
    hypothesis_template: rule.hypothesis,
    title: rule.title,
    message: rule.message,
    remediation: rule.remediation,
    lesson: rule.lesson,
  }),
);

// Named in the example policy. It has no detector yet, so it is off.
const planned = entry({
  rule_id: 'GR_RACE_CHECK_THEN_WRITE',
  category: 'race_condition',
  default_severity: 'medium',
  default_mode: 'off',
  cwe: ['CWE367'],
  languages: LANGUAGES,
  frameworks: [],
  path: 'needs_verification',
  prior: 0.3,
  hypothesis_template: null,
  title: 'A value is checked and then written',
  message: 'Another request may change the value between the check and the write.',
  remediation: 'Do the check and the write in one statement or one locked transaction.',
  lesson: 'This check is planned and does not run yet. A check and a later write are two steps that can overlap.',
});

export const RULES: ReadonlyMap<string, RuleMetadata> = new Map(
  [...secrets, ...architecture, ...candidates, planned].map((rule) => [rule.rule_id, rule]),
);
