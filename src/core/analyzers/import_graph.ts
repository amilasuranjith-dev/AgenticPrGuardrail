import type { FileSummary, ImportSummary } from '../../ports/language_adapter.js';
import { resolveImport, type PathAlias } from '../languages/resolve.js';

// The pipeline may not import the language layer, so it reads aliases through here.
export { parseTsconfigAliases } from '../languages/resolve.js';

export interface ImportEdge {
  readonly specifier: string;
  /** The repository file it points at, or null for a package or an unknown path. */
  readonly target: string | null;
  /** The package name, or null for a repository file or a relative path. */
  readonly packageName: string | null;
  readonly startLine: number;
  readonly endLine: number;
}

export interface Repository {
  readonly tracked: ReadonlySet<string>;
  readonly aliases: readonly PathAlias[];
}

/** Type only imports and re-exports are edges too: they still tie one layer to another. */
export function importEdges(summary: FileSummary, repository: Repository): ImportEdge[] {
  return summary.imports.flatMap((item) => edgesOf(summary, item, repository));
}

function edgesOf(summary: FileSummary, item: ImportSummary, repository: Repository): ImportEdge[] {
  const targets = resolveImport(
    { from: summary.path, language: summary.language, specifier: item.specifier, names: item.names },
    repository.tracked,
    repository.aliases,
  );
  const base = { specifier: item.specifier, startLine: item.startLine, endLine: item.endLine };
  if (targets.length > 0) return targets.map((target) => ({ ...base, target, packageName: null }));
  return [{ ...base, target: null, packageName: packageName(item.specifier, summary.language) }];
}

export function packageName(specifier: string, language: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return null;
  if (language === 'python') return specifier.split('.')[0] ?? null;
  const parts = specifier.replace(/^node:/, '').split('/');
  return parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

export function edgeKey(edge: ImportEdge): string {
  return edge.target ?? `package:${edge.packageName ?? edge.specifier}`;
}

/** Only the imports that this change adds. */
export function findNewEdges(before: readonly ImportEdge[], after: readonly ImportEdge[]): ImportEdge[] {
  const known = new Set(before.map(edgeKey));
  return after.filter((edge) => !known.has(edgeKey(edge)));
}
