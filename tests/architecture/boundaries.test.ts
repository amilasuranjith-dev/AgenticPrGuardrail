import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface Layer {
  readonly name: string;
  readonly dir: string;
  /** The only other layers it may import. */
  readonly allow?: readonly string[];
  /** Layers it must not import. Used for the outer layers. */
  readonly deny?: readonly string[];
}

const BASE = ['domain', 'ports'];

const layer = (name: string, dir: string, allow: readonly string[]): Layer => ({ name, dir, allow });

const LAYERS: readonly Layer[] = [
  layer('generated', 'src/generated', []),
  layer('domain', 'src/domain', ['generated']),
  layer('ports', 'src/ports', ['domain', 'generated']),
  layer('core_diff', 'src/core/diff', BASE),
  layer('core_secrets', 'src/core/secrets', BASE),
  layer('core_policy', 'src/core/policy', [...BASE, 'generated']),
  layer('core_languages', 'src/core/languages', BASE),
  layer('core_rules', 'src/core/rules', [...BASE, 'generated']),
  layer('core_analyzers', 'src/core/analyzers', [...BASE, 'core_rules', 'core_languages', 'core_secrets']),
  layer('core_context', 'src/core/context', [...BASE, 'core_languages']),
  layer('core_egress', 'src/core/egress', [...BASE, 'core_secrets']),
  layer('core_review', 'src/core/review', [...BASE, 'generated', 'core_rules', 'core_context', 'core_egress']),
  layer('core_pipeline', 'src/core/pipeline', [
    ...BASE, 'core_diff', 'core_secrets', 'core_policy', 'core_rules', 'core_analyzers',
    'core_context', 'core_egress', 'core_review',
  ]),
  layer('adapter_git', 'src/adapters/git', BASE),
  layer('adapter_parser', 'src/adapters/parser', [...BASE, 'core_languages']),
  layer('adapter_policy_file', 'src/adapters/policy_file', [...BASE, 'generated']),
  layer('adapter_transport', 'src/adapters/transport', [...BASE, 'core_egress']),
  layer('adapter_providers', 'src/adapters/providers', [...BASE, 'generated']),
  layer('adapter_storage', 'src/adapters/storage', BASE),
  layer('adapter_github', 'src/adapters/github', BASE),
  layer('adapter_reporters', 'src/adapters/reporters', BASE),
  layer('adapter_telemetry', 'src/adapters/telemetry', BASE),
  { name: 'composition', dir: 'src/composition', deny: ['cli', 'action'] },
  { name: 'cli', dir: 'src/cli', deny: ['action'] },
  { name: 'action', dir: 'src/action', deny: ['cli'] },
];

/** Modules that only the listed folders may import. */
const RESTRICTED: ReadonlyArray<{ modules: readonly string[]; onlyIn: string }> = [
  { modules: ['undici', 'http', 'https', 'http2', 'net', 'tls'], onlyIn: 'src/adapters/transport' },
  { modules: ['child_process'], onlyIn: 'src/adapters/git' },
  { modules: ['sqlite'], onlyIn: 'src/adapters/storage' },
  { modules: ['web-tree-sitter'], onlyIn: 'src/adapters/parser' },
  { modules: ['yaml'], onlyIn: 'src/adapters/policy_file' },
];

const FETCH_ALLOWED = ['src/adapters/transport', 'src/composition'];

interface Source {
  /** Module names written after import, from or require. */
  readonly specifiers: readonly string[];
  /** The code with comments removed and the contents of strings blanked. */
  readonly bare: string;
}

function scan(text: string): Source {
  const specifiers: string[] = [];
  let bare = '';
  let i = 0;
  // One entry per open template substitution: the count of braces open inside it.
  const templates: number[] = [];

  const skipQuoted = (quote: string): string => {
    const start = i;
    let inClass = false;
    while (i < text.length) {
      const char = text[i];
      if (char === '\\') {
        i += 2;
        continue;
      }
      if (quote === '/' && char === '[') inClass = true;
      else if (quote === '/' && char === ']') inClass = false;
      else if (char === quote && !inClass) break;
      else if (quote === '`' && char === '$' && text[i + 1] === '{') break;
      i += 1;
    }
    return text.slice(start, i);
  };

  const templatePart = (): void => {
    skipQuoted('`');
    if (text[i] === '$') {
      templates.push(0);
      bare += '${';
      i += 2;
    } else {
      bare += '`';
      i += 1;
    }
  };

  while (i < text.length) {
    const char = text[i] as string;
    const next = text[i + 1];
    if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      bare += ' ';
    } else if (char === '"' || char === "'") {
      const isSpecifier = /(?:(?<![\w$.])(?:from|import)|(?<![\w$.])(?:import|require)\s*\()\s*$/.test(bare);
      i += 1;
      const value = skipQuoted(char);
      i += 1;
      if (isSpecifier) specifiers.push(value);
      bare += char + char;
    } else if (char === '`') {
      i += 1;
      bare += '`';
      templatePart();
    } else if (char === '/' && /(?:^|[(,=:[!&|?{};+*%<>~^-]|\breturn)\s*$/.test(bare)) {
      i += 1;
      skipQuoted('/');
      i += 1;
      bare += '//';
    } else if (char === '}' && templates.at(-1) === 0) {
      templates.pop();
      bare += '}';
      i += 1;
      templatePart();
    } else {
      const open = templates.length - 1;
      if (open >= 0 && char === '{') templates[open] = (templates[open] as number) + 1;
      if (open >= 0 && char === '}') templates[open] = (templates[open] as number) - 1;
      bare += char;
      i += 1;
    }
  }
  return { specifiers, bare };
}

const inside = (file: string, dir: string): boolean => file.startsWith(`${dir}/`);
const layerOf = (file: string): Layer | undefined => LAYERS.find((item) => inside(file, item.dir));

function moduleName(specifier: string): string {
  const parts = specifier.replace(/^node:/, '').split('/');
  return parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

function checkImport(file: string, from: Layer, specifier: string): string | null {
  if (specifier.startsWith('.')) {
    const target = posix.join(posix.dirname(file), specifier);
    const to = layerOf(target);
    if (!to) return `imports ${specifier}, which is outside every layer`;
    if (to.name === from.name) return null;
    const allowed = from.allow ? from.allow.includes(to.name) : !from.deny?.includes(to.name);
    return allowed ? null : `${from.name} must not import ${to.name}`;
  }

  const name = moduleName(specifier);
  const rule = RESTRICTED.find((item) => item.modules.includes(name));
  if (rule && !inside(file, rule.onlyIn)) return `only ${rule.onlyIn} may import ${specifier}`;

  const isNode = specifier.startsWith('node:') || builtinModules.includes(name);
  const pure = ['generated', 'domain', 'ports'].includes(from.name);
  const core = from.name.startsWith('core_');
  if ((pure || core) && !isNode) return `${from.name} must not import the package ${specifier}`;
  if ((pure || core) && name === 'fs') return `${from.name} must not import ${specifier}`;
  if (pure && !(from.name === 'domain' && name === 'crypto')) {
    return `${from.name} must not import ${specifier}`;
  }
  return null;
}

function checkFile(file: string, text: string): string[] {
  const from = layerOf(file);
  if (!from) return [`${file}: is not part of any layer`];
  const { specifiers, bare } = scan(text);
  const problems = specifiers
    .map((specifier) => checkImport(file, from, specifier))
    .filter((problem) => problem !== null);

  if (/(?<![\w$.])(?:import|require)\s*\(\s*(?!["'\s])/.test(bare)) {
    problems.push('dynamic import needs a plain string');
  }
  const usesFetch = /(?<![\w$.])fetch\b|\bglobalThis\s*(?:\?\.|\.)\s*fetch\b/.test(bare);
  if (usesFetch && !FETCH_ALLOWED.some((dir) => inside(file, dir))) {
    problems.push('fetch is not allowed here');
  }
  return problems.map((problem) => `${file}: ${problem}`);
}

describe('architecture boundaries', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const files = readdirSync(new URL('../../src/', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map((file) => `src/${file.split(sep).join('/')}`)
    .filter((file) => /\.(?:[cm]?ts|[cm]?js)$/.test(file));

  it('holds for every source file', () => {
    expect(files.length).toBeGreaterThan(0);
    const problems = files.flatMap((file) => checkFile(file, readFileSync(posix.join(root.split(sep).join('/'), file), 'utf8')));
    expect(problems).toEqual([]);
  });
});

describe('the boundary check catches violations', () => {
  it.each([
    ['src/domain/a.ts', "import { x } from '../adapters/git/git_source.js';"],
    ['src/domain/a.ts', "import { readFileSync } from 'node:fs';"],
    ['src/domain/a.ts', "import fs from 'fs/promises';"],
    ['src/domain/a.ts', "import { parse } from 'yaml';"],
    ['src/core/pipeline/a.ts', "import { readFile } from 'node:fs/promises';"],
    ['src/core/diff/a.ts', "export * from '../rules/index.js';"],
    ['src/core/rules/a.ts', "const git = await import('node:child_process');"],
    ['src/core/rules/a.ts', 'const loaded = await import(name);'],
    ['src/adapters/github/a.ts', "import '../storage/store.js';"],
    ['src/adapters/providers/a.ts', "import { request } from 'node:https';"],
    ['src/adapters/reporters/a.ts', "const db = require('node:sqlite');"],
    ['src/adapters/providers/a.ts', "await fetch('https://example.invalid');"],
    ['src/core/review/a.ts', 'const send = globalThis.fetch;'],
    ['src/core/review/a.ts', 'const text = `${await fetch(url)}`;'],
    ['src/cli/a.ts', "import { run } from '../action/main.js';"],
    ['src/other/a.ts', ''],
  ])('%s: %s', (file, text) => {
    expect(checkFile(file, text)).not.toEqual([]);
  });

  it.each([
    ['src/domain/a.ts', "import { createHash } from 'node:crypto';"],
    ['src/domain/a.ts', "// import 'node:fs'\n/* fetch(url) */\nconst note = \"from 'node:fs', fetch()\";"],
    ['src/adapters/git/a.ts', "import { spawn } from 'node:child_process';"],
    ['src/adapters/transport/a.ts', "import { request } from 'node:https';\nawait fetch(url);"],
    ['src/core/review/a.ts', "import type { LLMProvider } from '../../ports/index.js';"],
  ])('allows %s: %s', (file, text) => {
    expect(checkFile(file, text)).toEqual([]);
  });
});
