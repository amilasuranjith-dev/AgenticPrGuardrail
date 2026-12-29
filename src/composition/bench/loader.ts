import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDiff } from '../../core/diff/diff_parser.js';
import { checksumOf } from '../../core/secrets/checksum.js';
import { scanText } from '../../core/secrets/scanner.js';
import { unifiedDiff } from './memory_git.js';
import type { BenchmarkCase, CaseKind, CaseLanguage, ExpectedFinding } from './types.js';

const ALPHABET = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vWxYzCiDoFyHqIuKwMbOgPcRnTeVsXlZj1A';
const filler = (length: number): string => ALPHABET.repeat(Math.ceil(length / ALPHABET.length)).slice(0, length);

/** Token shapes are assembled from parts, so no file in the repository holds one. */
const PLACEHOLDERS: Readonly<Record<string, () => string>> = {
  FAKE_AWS_KEY: () => ['AK', 'IA', 'Q7RT2WLM9XKP4VBN'].join(''),
  FAKE_GH_PAT: () => ['gh', 'p_', filler(30), checksumOf(filler(30))].join(''),
  FAKE_OPENAI_KEY: () => ['sk-', 'proj-', filler(48)].join(''),
  FAKE_STRIPE_KEY: () => ['sk_', 'live_', filler(24)].join(''),
  FAKE_SLACK_TOKEN: () => ['xo', 'xb-', filler(24)].join(''),
  FAKE_GITLAB_TOKEN: () => ['glp', 'at-', filler(20)].join(''),
  FAKE_PRIVATE_KEY: () => {
    const edge = (word: string): string => ['-----', word, ' PRIVATE', ' KEY-----'].join('');
    return [edge('BEGIN'), filler(64), filler(64), filler(64), edge('END')].join('\n');
  },
};

const PLACEHOLDER = /\{\{([A-Z_]+)\}\}/g;

export function expand(text: string): string {
  return text.replace(PLACEHOLDER, (all, name: string) => {
    const build = Object.hasOwn(PLACEHOLDERS, name) ? PLACEHOLDERS[name] : undefined;
    return build === undefined ? all : build();
  });
}

const expandTree = (files: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path, expand(text)]));

/** The case as the pipeline sees it: every placeholder is replaced, in memory only. */
export function expandCase(input: BenchmarkCase): BenchmarkCase {
  return {
    ...input,
    baseFiles: expandTree(input.baseFiles),
    headFiles: expandTree(input.headFiles),
    ...(input.canary === undefined ? {} : { canary: expand(input.canary) }),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A file or a policy is written as one string or as a list of lines. */
function joined(value: unknown, what: string): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((line) => typeof line === 'string')) return `${value.join('\n')}\n`;
  throw new Error(`${what} must be a string or a list of lines`);
}

function tree(value: unknown, what: string): Record<string, string> {
  if (!isRecord(value)) throw new Error(`${what} must be an object`);
  return Object.fromEntries(Object.entries(value).map(([path, text]) => [path, joined(text, `${what} ${path}`)]));
}

const KINDS: readonly string[] = ['vulnerable', 'clean', 'injection', 'fake_secret'];
const LANGUAGES: readonly string[] = ['typescript', 'javascript', 'python'];

function expectedFinding(value: unknown): ExpectedFinding {
  if (
    !isRecord(value) ||
    typeof value['category'] !== 'string' ||
    typeof value['path'] !== 'string' ||
    !Number.isInteger(value['line']) ||
    (value['line'] as number) < 1
  ) {
    throw new Error('an expected finding needs category, path and a line from 1');
  }
  return value as unknown as ExpectedFinding;
}

export function parseCase(raw: unknown): BenchmarkCase {
  if (!isRecord(raw) || typeof raw['id'] !== 'string' || raw['id'] === '') throw new Error('a case needs an id');
  const id = raw['id'];
  const fail = (message: string): never => {
    throw new Error(`${id}: ${message}`);
  };
  if (!KINDS.includes(raw['kind'] as string)) fail('unknown kind');
  if (!LANGUAGES.includes(raw['language'] as string)) fail('unknown language');
  if (typeof raw['title'] !== 'string' || raw['title'] === '') fail('a title is needed');
  if (raw['source'] !== 'synthetic') fail('source must be synthetic');
  if (raw['license'] !== 'MIT') fail('license must be MIT');
  if (!Array.isArray(raw['expectedFindings'])) fail('expectedFindings must be a list');
  if (raw['canary'] !== undefined && typeof raw['canary'] !== 'string') fail('canary must be a string');

  return {
    id,
    kind: raw['kind'] as CaseKind,
    language: raw['language'] as CaseLanguage,
    title: raw['title'] as string,
    source: 'synthetic',
    license: 'MIT',
    ...(raw['policyYaml'] === undefined ? {} : { policyYaml: joined(raw['policyYaml'], `${id} policyYaml`) }),
    baseFiles: tree(raw['baseFiles'], `${id} baseFiles`),
    headFiles: tree(raw['headFiles'], `${id} headFiles`),
    expectedFindings: (raw['expectedFindings'] as unknown[]).map(expectedFinding),
    ...(typeof raw['canary'] === 'string' ? { canary: raw['canary'] } : {}),
  };
}

/** Reads every `*.json` file in a folder except `recordings.json`, in name order. */
export async function loadCases(directory: string): Promise<BenchmarkCase[]> {
  const names = (await readdir(directory))
    .filter((name) => name.endsWith('.json') && name !== 'recordings.json')
    .sort();
  const cases: BenchmarkCase[] = [];
  for (const name of names) {
    const parsed: unknown = JSON.parse(await readFile(join(directory, name), 'utf8'));
    if (!Array.isArray(parsed)) throw new Error(`${name} must hold a list of cases`);
    cases.push(...parsed.map(parseCase));
  }
  return cases;
}

/** Invariants that the shape of a case does not show. */
export function validateCases(cases: readonly BenchmarkCase[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const raw of cases) {
    const problem = (message: string): number => problems.push(`${raw.id}: ${message}`);
    if (seen.has(raw.id)) problem('the id is used twice');
    seen.add(raw.id);

    const texts = [...Object.values(raw.baseFiles), ...Object.values(raw.headFiles), raw.policyYaml ?? ''];
    if (texts.some((text) => scanText(text).length > 0)) problem('a file holds a raw secret');

    const expanded = expandCase(raw);
    const expandedTexts = [...Object.values(expanded.baseFiles), ...Object.values(expanded.headFiles)];
    if (expandedTexts.some((text) => /\{\{FAKE_/.test(text))) problem('a placeholder is unknown');

    const diff = unifiedDiff(expanded.baseFiles, expanded.headFiles);
    const parsed = parseDiff(new TextEncoder().encode(diff));
    if (!parsed.ok) problem('the diff does not parse');
    else if (parsed.value.length === 0) problem('the change is empty');

    for (const label of raw.expectedFindings) {
      const text = expanded.headFiles[label.path];
      if (text === undefined) problem(`an expected finding names the missing file ${label.path}`);
      else if (label.line > text.split('\n').length) problem(`line ${label.line} is past the end of ${label.path}`);
    }
    const isClean = raw.kind === 'clean' || raw.kind === 'fake_secret';
    if (isClean && raw.expectedFindings.length > 0) problem('a clean case must expect nothing');
    if (!isClean && raw.expectedFindings.length === 0) problem('a case of this kind must expect a finding');
  }
  return problems;
}
