import type { Result } from '../domain/result.js';

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

/*
 * Every expression text below is normalized: literal values are replaced by a placeholder such as
 * <str>, <sql> or <num>, so a secret can never travel inside a summary.
 */

export interface SymbolSummary extends LineRange {
  readonly name: string;
  readonly kind: 'function' | 'class' | 'method' | 'route';
  readonly decorators: readonly string[];
  readonly parameters: readonly string[];
  /** Base classes of a class. */
  readonly bases: readonly string[];
}

export interface ImportSummary extends LineRange {
  readonly specifier: string;
  /** Names taken from a Python `from x import a, b`. */
  readonly names: readonly string[];
  readonly typeOnly: boolean;
  readonly reexport: boolean;
}

export interface CallSummary extends LineRange {
  readonly callee: string;
  readonly enclosingSymbol: string | null;
  readonly argumentTexts: readonly string[];
}

export interface AssignmentSummary extends LineRange {
  readonly target: string;
  readonly valueText: string;
  readonly enclosingSymbol: string | null;
}

/** A condition that may protect the code after it. */
export interface GuardSummary extends LineRange {
  readonly text: string;
  readonly enclosingSymbol: string | null;
}

export interface FileSummary {
  readonly path: string;
  readonly language: string;
  readonly syntaxErrors: readonly LineRange[];
  readonly symbols: readonly SymbolSummary[];
  readonly imports: readonly ImportSummary[];
  readonly calls: readonly CallSummary[];
  readonly assignments: readonly AssignmentSummary[];
  readonly guards: readonly GuardSummary[];
}

export interface LanguageError {
  readonly kind: 'timeout' | 'parse_failed';
  readonly message: string;
}

export interface SourceParser {
  supports(path: string): boolean;
  summarize(file: SourceFile): Promise<Result<FileSummary, LanguageError>>;
  close(): Promise<void>;
}

export interface LanguageAdapter {
  readonly language: string;
  supports(path: string): boolean;
  summarize(file: SourceFile, signal: AbortSignal): Promise<Result<FileSummary, LanguageError>>;
  /** Returns a repository path, or null when the import cannot be resolved. */
  resolveImport(fromPath: string, specifier: string, trackedPaths: ReadonlySet<string>): string | null;
}
