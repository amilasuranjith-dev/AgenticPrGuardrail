import { randomUUID } from 'node:crypto';
import { GitCliSource } from '../adapters/git/git_source.js';
import { createParser } from '../adapters/parser/worker_pool.js';
import { readPolicyDocument } from '../adapters/policy_file/yaml_reader.js';
import { createAnthropicProvider } from '../adapters/providers/anthropic.js';
import { createGeminiProvider } from '../adapters/providers/gemini.js';
import { createOllamaProvider, OLLAMA_DEFAULT_URL } from '../adapters/providers/ollama.js';
import { createOpenAiProvider } from '../adapters/providers/openai.js';
import { createReporter, type ReportFormat } from './create_reporter.js';
import { probeLoopback } from '../adapters/transport/loopback.js';
import { createModelTransport } from '../adapters/transport/model_transport.js';
import { EgressGate } from '../core/egress/gate.js';
import { ReceiptAuthority } from '../core/egress/receipt.js';
import {
  runGuardrailReview,
  type ConnectModel,
  type ReviewDependencies,
  type ReviewRequest,
  type ReviewResult,
} from '../core/pipeline/review.js';
import type { ScanError } from '../core/pipeline/scan.js';
import { SecretRedactor } from '../core/secrets/redactor.js';
import { priceFor } from '../domain/money.js';
import { err, ok, type Result } from '../domain/result.js';
import type { Policy } from '../domain/types.js';
import type { LLMProvider } from '../ports/llm_provider.js';
import type { ModelTransport } from '../ports/model_transport.js';
import type { Reporter } from '../ports/reporter.js';
import { createCache } from './create_cache.js';

export const PROVIDER_NAMES = ['none', 'anthropic', 'openai', 'gemini', 'ollama'] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];
type ModelProviderName = Exclude<ProviderName, 'none'>;

/** API keys come from the environment only. */
export const API_KEY_VARIABLES = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
} as const;

export interface ReviewOptions {
  readonly cwd: string;
  readonly format: ReportFormat;
  readonly write: (text: string) => void;
  readonly output?: string;
  /** Replaces `llm.provider` from the policy. */
  readonly provider?: ProviderName;
  /** Replaces `llm.model` from the policy. */
  readonly model?: string;
  /** Policy and suppressions from a trusted place. See `ScanDependencies.trusted`. */
  readonly trusted?: ReviewDependencies['trusted'];
  /** False for a change that is not trusted: no model is called and no verdict is read or kept. */
  readonly allowModel?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** For tests with a local fake server. The environment cannot redirect a cloud provider. */
  readonly baseUrls?: Partial<Record<ModelProviderName, string>>;
  /** Where cache problems that the user should know about go. */
  readonly warn?: (message: string) => void;
}

export interface Review {
  run(request: ReviewRequest): Promise<Result<ReviewResult, ScanError>>;
  readonly reporter: Reporter;
}

/** `OLLAMA_HOST` is often a bare host and port, or the address the server listens on. */
export function ollamaUrl(env: Readonly<Record<string, string | undefined>>): string {
  const host = env['OLLAMA_HOST'];
  if (host === undefined || host === '') return OLLAMA_DEFAULT_URL;
  const url = host.includes('://') ? host : `http://${host}`;
  return url.replace('//0.0.0.0', '//127.0.0.1').replace(/\/+$/, '');
}

function createProvider(
  name: ModelProviderName,
  transport: ModelTransport,
  env: Readonly<Record<string, string | undefined>>,
  baseUrls: ReviewOptions['baseUrls'],
): LLMProvider {
  const baseUrl = baseUrls?.[name];
  const custom = baseUrl === undefined ? {} : { baseUrl };
  if (name === 'ollama') {
    return createOllamaProvider({ transport, baseUrl: baseUrl ?? ollamaUrl(env), probe: probeLoopback });
  }
  const options = { transport, apiKey: env[API_KEY_VARIABLES[name]] ?? '', ...custom };
  if (name === 'anthropic') return createAnthropicProvider(options);
  if (name === 'openai') return createOpenAiProvider(options);
  return createGeminiProvider(options);
}

function connector(options: ReviewOptions, clock: { nowMs(): number }): ConnectModel {
  const env = options.env ?? process.env;
  return (policy: Policy, runId: string) => {
    const name = options.provider ?? policy.llm?.provider ?? 'none';
    if (name === 'none' || options.allowModel === false) return ok(null);
    const alias = options.model ?? policy.llm?.model;
    if (alias === undefined) return err({ message: 'no model is set: add llm.model to the policy' });

    const card = policy.llm?.models;
    const entry = card !== undefined && Object.hasOwn(card, alias) ? card[alias] : undefined;
    const authority = new ReceiptAuthority(clock);
    const transport = createModelTransport({
      authority,
      provider: name,
      runId,
      allowExternalEgress: policy.privacy?.allow_external_egress === true,
    });
    return ok({
      provider: createProvider(name, transport, env, options.baseUrls),
      gate: new EgressGate({ authority, redactor: new SecretRedactor(), provider: name, runId }),
      price: priceFor(card, alias, name === 'ollama'),
      modelId: entry?.vendor_id ?? alias,
      modelAlias: alias,
    });
  };
}

export function createReview(options: ReviewOptions): Review {
  const clock = { nowMs: () => Date.now() };
  const dependencies = {
    git: new GitCliSource(options.cwd),
    clock,
    newRunId: () => `run_${randomUUID()}`,
    readPolicy: readPolicyDocument,
    redactor: new SecretRedactor(),
    connectModel: connector(options, clock),
    ...(options.trusted === undefined ? {} : { trusted: options.trusted }),
  };
  return {
    async run(request) {
      const parser = createParser();
      const handle =
        options.allowModel === false
          ? null
          : createCache({
              env: options.env ?? process.env,
              cwd: options.cwd,
              ...(options.warn === undefined ? {} : { warn: options.warn }),
            });
      try {
        const cached = handle?.cache === undefined ? {} : { cache: handle.cache };
        return await runGuardrailReview({ ...dependencies, ...cached, parser }, request);
      } finally {
        await handle?.close();
        await parser.close();
      }
    },
    reporter: createReporter(options),
  };
}
