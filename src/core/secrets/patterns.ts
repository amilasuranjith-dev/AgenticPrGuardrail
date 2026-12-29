/** The placeholder type of each secret rule. */
export const SECRET_TYPES = {
  GR_SECRET_PRIVATE_KEY: 'PRIVATE_KEY',
  GR_SECRET_AWS_ACCESS_KEY: 'AWS_KEY',
  GR_SECRET_AWS_SECRET_KEY: 'AWS_SECRET',
  GR_SECRET_GCP_API_KEY: 'GCP_KEY',
  GR_SECRET_AZURE_STORAGE_KEY: 'AZURE_KEY',
  GR_SECRET_GITHUB_TOKEN: 'GITHUB_TOKEN',
  GR_SECRET_GITLAB_TOKEN: 'GITLAB_TOKEN',
  GR_SECRET_SLACK_TOKEN: 'SLACK_TOKEN',
  GR_SECRET_SLACK_WEBHOOK: 'SLACK_WEBHOOK',
  GR_SECRET_STRIPE_KEY: 'STRIPE_KEY',
  GR_SECRET_ANTHROPIC_KEY: 'ANTHROPIC_KEY',
  GR_SECRET_OPENAI_KEY: 'OPENAI_KEY',
  GR_SECRET_NPM_TOKEN: 'NPM_TOKEN',
  GR_SECRET_PYPI_TOKEN: 'PYPI_TOKEN',
  GR_SECRET_JWT: 'JWT',
  GR_SECRET_DATABASE_URL: 'DB_PASSWORD',
  GR_SECRET_GENERIC: 'GENERIC',
} as const;

export type SecretRuleId = keyof typeof SECRET_TYPES;

export interface TokenPattern {
  readonly ruleId: SecretRuleId;
  readonly prefixes: readonly string[];
  /** Checked against one whole run of token characters, never searched inside it. */
  readonly pattern: RegExp;
  readonly maxLength: number;
  readonly checksum?: boolean;
}

// Order matters: the Anthropic prefix is also an OpenAI prefix.
export const TOKEN_PATTERNS: readonly TokenPattern[] = [
  { ruleId: 'GR_SECRET_AWS_ACCESS_KEY', prefixes: ['AKIA', 'ASIA'], pattern: /^A[KS]IA[0-9A-Z]{16}$/, maxLength: 20 },
  { ruleId: 'GR_SECRET_GCP_API_KEY', prefixes: ['AIza'], pattern: /^AIza[0-9A-Za-z_-]{35}$/, maxLength: 39 },
  { ruleId: 'GR_SECRET_GITHUB_TOKEN', prefixes: ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'], pattern: /^gh[pousr]_[A-Za-z0-9]{36}$/, maxLength: 40, checksum: true },
  { ruleId: 'GR_SECRET_GITHUB_TOKEN', prefixes: ['github_pat_'], pattern: /^github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}$/, maxLength: 93 },
  { ruleId: 'GR_SECRET_GITLAB_TOKEN', prefixes: ['glpat-'], pattern: /^glpat-[A-Za-z0-9_-]{20,64}$/, maxLength: 70 },
  { ruleId: 'GR_SECRET_SLACK_TOKEN', prefixes: ['xox'], pattern: /^xox[abprs]-[A-Za-z0-9-]{10,250}$/, maxLength: 255 },
  { ruleId: 'GR_SECRET_STRIPE_KEY', prefixes: ['sk_live_', 'rk_live_'], pattern: /^[sr]k_live_[A-Za-z0-9]{24,250}$/, maxLength: 258 },
  { ruleId: 'GR_SECRET_ANTHROPIC_KEY', prefixes: ['sk-ant-'], pattern: /^sk-ant-[A-Za-z0-9_-]{32,300}$/, maxLength: 307 },
  { ruleId: 'GR_SECRET_OPENAI_KEY', prefixes: ['sk-'], pattern: /^sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,300}|[A-Za-z0-9]{40,200})$/, maxLength: 320 },
  { ruleId: 'GR_SECRET_NPM_TOKEN', prefixes: ['npm_'], pattern: /^npm_[A-Za-z0-9]{36}$/, maxLength: 40, checksum: true },
  { ruleId: 'GR_SECRET_PYPI_TOKEN', prefixes: ['pypi-'], pattern: /^pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,1000}$/, maxLength: 1020 },
];

/** Patterns with a fixed literal start. Group 1 is the secret and ends the match. */
export const LITERAL_PATTERNS: ReadonlyArray<{ ruleId: SecretRuleId; pattern: RegExp }> = [
  { ruleId: 'GR_SECRET_AZURE_STORAGE_KEY', pattern: /AccountKey=([A-Za-z0-9+/]{86}==)/g },
  { ruleId: 'GR_SECRET_SLACK_WEBHOOK', pattern: /hooks\.slack\.com\/services\/(T[A-Z0-9]{6,20}\/B[A-Z0-9]{6,20}\/[A-Za-z0-9]{20,40})/g },
];

/** Group 1 is the password. Every repeat is bounded. */
export const DATABASE_URL =
  /(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s:/@"'`]{0,100}:([^\s/@"'`]{3,200})@/g;

export const SECRET_KEYWORD =
  /secret|token|passw(?:or)?d|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credential/gi;

export const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
export const PEM_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
