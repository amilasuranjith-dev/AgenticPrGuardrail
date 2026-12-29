import type { Result } from '../domain/result.js';

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

export interface SymbolSummary extends LineRange {
  readonly name: string;
  readonly kind: 'function' | 'class' | 'method' | 'route';
  readonly decorators: readonly string[];
}

export interface ImportSummary extends LineRange {
  readonly specifier: string;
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

export interface FileSummary {
  readonly path: string;
  readonly language: string;
  readonly syntaxErrors: readonly LineRange[];
  readonly symbols: readonly SymbolSummary[];
  readonly imports: readonly ImportSummary[];
  readonly calls: readonly CallSummary[];
  readonly assignments: readonly AssignmentSummary[];
}

export interface LanguageError {
  readonly kind: 'timeout' | 'parse_failed';
  readonly message: string;
}

export interface LanguageAdapter {
  readonly language: string;
  supports(path: string): boolean;
  summarize(file: SourceFile, signal: AbortSignal): Promise<Result<FileSummary, LanguageError>>;
  /** Returns a repository path, or null when the import cannot be resolved. */
  resolveImport(fromPath: string, specifier: string, trackedPaths: ReadonlySet<string>): string | null;
}
