import type { Disposition, Severity } from '../../domain/types.js';

export interface SecretRule {
  readonly title: string;
  readonly severity: Severity;
  readonly disposition: Disposition;
  readonly confidence: number;
}

// Provider secrets block by default. A generic match is only advice.
const provider = (name: string, severity: Severity = 'critical'): SecretRule => ({
  title: `Provider secret (${name})`,
  severity,
  disposition: 'blocking',
  confidence: 0.95,
});

export const SECRET_RULES: Readonly<Record<string, SecretRule>> = {
  GR_SECRET_PRIVATE_KEY: provider('private key'),
  GR_SECRET_AWS_ACCESS_KEY: provider('AWS access key'),
  GR_SECRET_AWS_SECRET_KEY: provider('AWS secret key'),
  GR_SECRET_GCP_API_KEY: provider('Google Cloud API key', 'high'),
  GR_SECRET_AZURE_STORAGE_KEY: provider('Azure storage key'),
  GR_SECRET_GITHUB_TOKEN: provider('GitHub token'),
  GR_SECRET_GITLAB_TOKEN: provider('GitLab token'),
  GR_SECRET_SLACK_TOKEN: provider('Slack token', 'high'),
  GR_SECRET_SLACK_WEBHOOK: provider('Slack webhook', 'high'),
  GR_SECRET_STRIPE_KEY: provider('Stripe live key'),
  GR_SECRET_ANTHROPIC_KEY: provider('Anthropic API key'),
  GR_SECRET_OPENAI_KEY: provider('OpenAI API key'),
  GR_SECRET_NPM_TOKEN: provider('npm token'),
  GR_SECRET_PYPI_TOKEN: provider('PyPI token'),
  GR_SECRET_JWT: provider('signed JSON web token', 'high'),
  GR_SECRET_DATABASE_URL: provider('database password in a URL', 'high'),
  GR_SECRET_GENERIC: {
    title: 'Possible secret assigned to a secret name',
    severity: 'medium',
    disposition: 'advisory',
    confidence: 0.6,
  },
};

export const SECRET_MESSAGE =
  'This value looks like a live secret. It stays in git history even after the line is deleted.';
export const SECRET_FIX = 'Rotate this key now, then load it from the environment.';
