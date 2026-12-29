import type { FileSummary } from '../../ports/language_adapter.js';
import { extractJavaScript, JAVASCRIPT_EXTENSIONS } from './javascript.js';
import { extractPython, PYTHON_EXTENSIONS } from './python.js';
import type { SyntaxNode } from './syntax.js';

export const TYPESCRIPT_EXTENSIONS = ['.ts', '.mts', '.cts'] as const;

export type GrammarName = 'typescript' | 'tsx' | 'javascript' | 'python';

export const GRAMMAR_FILES: Readonly<Record<GrammarName, string>> = {
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
  python: 'tree-sitter-python.wasm',
};

/** The grammar a path needs, or null when the language is not analyzed. */
export function grammarFor(path: string): GrammarName | null {
  const name = path.toLowerCase();
  const has = (extensions: readonly string[]): boolean => extensions.some((ext) => name.endsWith(ext));
  if (name.endsWith('.tsx')) return 'tsx';
  if (has(TYPESCRIPT_EXTENSIONS)) return 'typescript';
  if (has(JAVASCRIPT_EXTENSIONS)) return 'javascript';
  if (has(PYTHON_EXTENSIONS)) return 'python';
  return null;
}

export function extractSummary(
  grammar: GrammarName,
  path: string,
  source: string,
  root: SyntaxNode,
): FileSummary {
  if (grammar === 'python') return extractPython(path, source, root);
  const language = grammar === 'javascript' ? 'javascript' : 'typescript';
  return extractJavaScript(path, language, source, root);
}
