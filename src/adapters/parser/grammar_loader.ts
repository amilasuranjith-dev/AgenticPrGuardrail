import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Language, Parser } from 'web-tree-sitter';
import { GRAMMAR_FILES, type GrammarName } from '../../core/languages/typescript.js';

const RUNTIME_FILE = 'web-tree-sitter.wasm';

const PACKAGES: Readonly<Record<GrammarName, string>> = {
  typescript: 'tree-sitter-typescript',
  tsx: 'tree-sitter-typescript',
  javascript: 'tree-sitter-javascript',
  python: 'tree-sitter-python',
};

export interface GrammarStoreOptions {
  /** Expected SHA-256 by file name. Defaults to grammars/checksums.json. */
  readonly checksums?: Readonly<Record<string, string>>;
}

let runtime: Promise<void> | null = null;

/** Loads a grammar only when a file needs it, and only after its checksum matches. */
export class GrammarStore {
  private readonly languages = new Map<GrammarName, Promise<Language>>();
  private checksums: Readonly<Record<string, string>> | null;

  constructor(options: GrammarStoreOptions = {}) {
    this.checksums = options.checksums ?? null;
  }

  async parserFor(grammar: GrammarName): Promise<Parser> {
    await this.startRuntime();
    let language = this.languages.get(grammar);
    if (language === undefined) {
      language = this.loadLanguage(grammar);
      this.languages.set(grammar, language);
    }
    const parser = new Parser();
    parser.setLanguage(await language);
    return parser;
  }

  loadedGrammars(): GrammarName[] {
    return [...this.languages.keys()];
  }

  private async loadLanguage(grammar: GrammarName): Promise<Language> {
    const file = GRAMMAR_FILES[grammar];
    return Language.load(this.verified(file, () => packageFile(PACKAGES[grammar], file)));
  }

  private async startRuntime(): Promise<void> {
    // Verified on every store, although the runtime itself starts once per process.
    const bytes = this.verified(RUNTIME_FILE, () =>
      createRequire(import.meta.url).resolve(`web-tree-sitter/${RUNTIME_FILE}`),
    );
    runtime ??= Parser.init({ wasmBinary: bytes }).catch((cause: unknown) => {
      runtime = null;
      throw cause;
    });
    await runtime;
  }

  private verified(file: string, fallback: () => string): Uint8Array {
    this.checksums ??= readChecksums();
    const expected = this.checksums[file];
    if (expected === undefined) throw new Error(`no checksum is recorded for ${file}`);
    const built = fileURLToPath(new URL(`./grammars/${file}`, import.meta.url));
    const bytes = readFileSync(existsSync(built) ? built : fallback());
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== expected) throw new Error(`the checksum of ${file} does not match`);
    return new Uint8Array(bytes);
  }
}

function packageFile(name: string, file: string): string {
  return join(dirname(createRequire(import.meta.url).resolve(`${name}/package.json`)), file);
}

function readChecksums(): Readonly<Record<string, string>> {
  // First the path from dist/, then the path from src/adapters/parser/.
  for (const relative of ['../grammars/checksums.json', '../../../grammars/checksums.json']) {
    const path = fileURLToPath(new URL(relative, import.meta.url));
    if (!existsSync(path)) continue;
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { files?: Record<string, string> };
    return parsed.files ?? {};
  }
  throw new Error('grammars/checksums.json is missing, run "npm run grammars:copy"');
}
