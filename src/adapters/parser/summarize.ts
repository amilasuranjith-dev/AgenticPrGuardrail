import { readTree, type SyntaxNode } from '../../core/languages/syntax.js';
import { extractSummary, type GrammarName } from '../../core/languages/typescript.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { FileSummary, LanguageError, SourceFile } from '../../ports/language_adapter.js';
import type { GrammarStore } from './grammar_loader.js';

export const DEFAULT_TIMEOUT_MS = 500;

/** The tree and the cursor never leave this function, so WASM memory stays flat. */
export async function summarizeSource(
  store: GrammarStore,
  grammar: GrammarName,
  file: SourceFile,
  timeoutMs: number,
): Promise<Result<FileSummary, LanguageError>> {
  try {
    const parser = await store.parserFor(grammar);
    let root: SyntaxNode;
    try {
      const deadline = performance.now() + timeoutMs;
      const tree = parser.parse(file.text, null, { progressCallback: () => performance.now() >= deadline });
      try {
        if (tree === null || performance.now() >= deadline) {
          return err({ kind: 'timeout', message: `parsing took longer than ${timeoutMs} ms` });
        }
        const cursor = tree.walk();
        try {
          root = readTree(cursor);
        } finally {
          cursor.delete();
        }
      } finally {
        tree?.delete();
      }
    } finally {
      parser.delete();
    }
    return ok(extractSummary(grammar, file.path, file.text, root));
  } catch (cause) {
    return err({ kind: 'parse_failed', message: cause instanceof Error ? cause.message : 'parsing failed' });
  }
}
