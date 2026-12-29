import { computeFingerprint, findingId, type Fingerprinter } from '../../domain/fingerprint.js';
import { matchesAny, matchesGlob } from '../../domain/glob.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { Finding, Policy } from '../../domain/types.js';
import type { FileSummary } from '../../ports/language_adapter.js';
import { ARCHITECTURE_RULES } from '../rules/architecture_rules.js';
import { edgeKey, importEdges, packageName, type ImportEdge, type Repository } from './import_graph.js';

export const ARCHITECTURE_ANALYZER_VERSION = '0.1.0';

/** How many files without a layer, such as barrel files, are followed. */
const MAX_STEPS = 3;

export type Side = 'base' | 'head';

export interface ArchitectureInput {
  /** The changed files after the change. */
  readonly files: readonly FileSummary[];
  /** The same files before the change, keyed by their new path. */
  readonly previousFiles: ReadonlyMap<string, FileSummary>;
  readonly repository: Repository;
  /** Reads an unchanged or changed file that an import leads through. */
  readonly load: (path: string, side: Side) => Promise<FileSummary | null>;
  readonly policy: Policy;
  readonly run: Finding['run'];
  readonly nowMs: number;
  readonly fingerprint?: Fingerprinter;
}

export interface ArchitectureOutput {
  readonly findings: readonly Finding[];
  /** Violations that were already there before this change. */
  readonly existing: number;
}

export interface ArchitectureError {
  readonly message: string;
}

type RuleId = 'GR_ARCH_LAYER_VIOLATION' | 'GR_ARCH_RESTRICTED_IMPORT';

interface Violation {
  readonly ruleId: RuleId;
  /** What makes two violations in one file the same one. */
  readonly key: string;
  readonly edge: ImportEdge;
  /** The files passed through, ending at the forbidden target. */
  readonly chain: readonly string[];
  readonly detail: string;
}

export async function analyzeArchitecture(
  input: ArchitectureInput,
): Promise<Result<ArchitectureOutput, ArchitectureError>> {
  const findings: Finding[] = [];
  let existing = 0;

  for (const file of input.files) {
    const after = await violationsIn(file, 'head', input);
    if (!after.ok) return after;
    if (after.value.length === 0) continue;

    const previous = input.previousFiles.get(file.path);
    const before = previous === undefined ? ok([]) : await violationsIn(previous, 'base', input);
    if (!before.ok) return before;
    const known = new Set(before.value.map((violation) => violation.key));

    for (const violation of after.value) {
      if (known.has(violation.key)) {
        existing += 1;
        continue;
      }
      const finding = toFinding(file.path, violation, input);
      if (finding !== null) findings.push(finding);
    }
  }
  return ok({ findings, existing });
}

async function violationsIn(
  file: FileSummary,
  side: Side,
  input: ArchitectureInput,
): Promise<Result<readonly Violation[], ArchitectureError>> {
  const found = new Map<string, Violation>();
  const add = (violation: Violation): void => {
    if (!found.has(violation.key)) found.set(violation.key, violation);
  };
  const edges = importEdges(file, input.repository);

  for (const edge of edges) {
    const name = edge.packageName ?? (edge.target === null ? packageName(edge.specifier, file.language) : null);
    if (name === null) continue;
    for (const [ruleName, rule] of Object.entries(input.policy.restricted_imports ?? {})) {
      const restricted = rule.packages.some((item) => item.replace(/^node:/, '') === name);
      if (!restricted || matchesAny(rule.except_paths, file.path)) continue;
      add({
        ruleId: 'GR_ARCH_RESTRICTED_IMPORT',
        key: `GR_ARCH_RESTRICTED_IMPORT ${ruleName} ${name}`,
        edge,
        chain: [edge.specifier],
        detail: rule.message,
      });
    }
  }

  const own = layerOf(file.path, input.policy);
  if (!own.ok) return own;
  if (own.value === null) return ok([...found.values()]);
  const from = own.value;
  const layer = input.policy.layers?.[from];

  for (const edge of edges) {
    if (edge.target === null) continue;
    const queue: { path: string; chain: string[] }[] = [{ path: edge.target, chain: [edge.target] }];
    const seen = new Set<string>([file.path]);
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (seen.has(next.path)) continue;
      seen.add(next.path);
      const target = layerOf(next.path, input.policy);
      if (!target.ok) return target;
      const to = target.value;
      if (to !== null) {
        const allowed =
          to === from ||
          (layer?.allow !== undefined ? layer.allow.includes(to) : !(layer?.deny?.includes(to) ?? false));
        if (!allowed) {
          add({
            ruleId: 'GR_ARCH_LAYER_VIOLATION',
            key: `GR_ARCH_LAYER_VIOLATION ${next.chain.length > 1 ? next.path : edgeKey(edge)}`,
            edge,
            chain: next.chain,
            detail: `Layer "${from}" must not import layer "${to}".`,
          });
        }
        continue;
      }
      if (next.chain.length > MAX_STEPS) continue;
      const through = await input.load(next.path, side);
      if (through === null) continue;
      for (const step of importEdges(through, input.repository)) {
        if (step.target !== null) queue.push({ path: step.target, chain: [...next.chain, step.target] });
      }
    }
  }
  return ok([...found.values()]);
}

/** The most specific matching layer. Two layers that are equally specific are a policy error. */
export function layerOf(path: string, policy: Policy): Result<string | null, ArchitectureError> {
  let best: string | null = null;
  let tie: string | null = null;
  let bestScore = -1;
  for (const [name, layer] of Object.entries(policy.layers ?? {})) {
    for (const pattern of layer.paths) {
      if (!matchesGlob(pattern, path)) continue;
      const score = specificity(pattern);
      if (score > bestScore) {
        best = name;
        tie = null;
        bestScore = score;
      } else if (score === bestScore && name !== best) {
        tie = name;
      }
    }
  }
  return tie === null
    ? ok(best)
    : err({ message: `${path} matches layers "${best}" and "${tie}" equally. Make one path more specific.` });
}

/** The fixed start of a pattern counts first, then every fixed character. */
function specificity(pattern: string): number {
  const prefix = pattern.search(/[*?]/);
  const fixed = pattern.replace(/[*?/]/g, '').length;
  return (prefix === -1 ? pattern.length + 1 : prefix) * 10_000 + fixed;
}

function toFinding(path: string, violation: Violation, input: ArchitectureInput): Finding | null {
  const { ruleId, edge } = violation;
  const rule = ARCHITECTURE_RULES[ruleId];
  const override = input.policy.rules?.[ruleId];
  const mode = override?.mode ?? rule.mode;
  if (mode === 'off') return null;

  const fingerprint = (input.fingerprint ?? computeFingerprint)({
    ruleId,
    path,
    symbol: null,
    normalizedSink: violation.key,
    occurrence: 1,
  });
  const trail = [path, ...violation.chain].join(' -> ');
  const evidence: Finding['evidence'][number] = {
    role: 'boundary',
    path,
    start_line: edge.startLine,
    end_line: edge.endLine,
    commit_sha: input.run.head_sha,
    snippet: `import "${edge.specifier}"`.slice(0, 600),
    note: trail.slice(0, 300),
  };

  return {
    schema_version: '1.0',
    finding_id: findingId(fingerprint),
    fingerprint,
    rule_id: ruleId,
    title: rule.title,
    category: rule.category,
    cwe: [],
    severity: override?.severity ?? rule.severity,
    confidence: 1,
    confidence_band: 'high',
    origin: 'deterministic',
    analyzers: [{ name: 'architecture_engine', version: ARCHITECTURE_ANALYZER_VERSION }],
    verdict: 'not_required',
    disposition: mode === 'enforce' ? 'blocking' : 'advisory',
    status: 'open',
    location: {
      path,
      start_line: edge.startLine,
      end_line: edge.endLine,
      side: 'RIGHT',
      symbol: null,
      in_diff: true,
    },
    evidence: [evidence],
    message: `${rule.message} ${violation.detail} Path: ${trail}`.slice(0, 1000),
    remediation: {
      summary: rule.remediation,
      example_before: null,
      example_after: null,
      auto_applicable: false,
    },
    suppression: null,
    run: input.run,
    created_at_ms: input.nowMs,
  };
}
