// Copies the WASM grammars into dist/grammars and records or checks their SHA-256.
//   (no flag)  copy, then check; records the checksums when none exist yet
//   --write    copy and record the checksums again
//   --check    check the installed files against the record, copy nothing
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.argv.find((argument) => argument.startsWith('--out='));
const outDirectory = out === undefined ? join(root, 'dist', 'grammars') : out.slice('--out='.length);
const record = join(root, 'grammars', 'checksums.json');

const SOURCES = [
  'web-tree-sitter/web-tree-sitter.wasm',
  'tree-sitter-typescript/tree-sitter-typescript.wasm',
  'tree-sitter-typescript/tree-sitter-tsx.wasm',
  'tree-sitter-javascript/tree-sitter-javascript.wasm',
  'tree-sitter-python/tree-sitter-python.wasm',
];

const write = process.argv.includes('--write');
const check = process.argv.includes('--check');

const files = {};
for (const source of SOURCES) {
  const from = join(root, 'node_modules', ...source.split('/'));
  files[source.split('/')[1]] = createHash('sha256').update(readFileSync(from)).digest('hex');
}

if (write || (!check && !existsSync(record))) {
  mkdirSync(join(root, 'grammars'), { recursive: true });
  writeFileSync(record, `${JSON.stringify({ algorithm: 'sha256', files }, null, 2)}\n`);
  console.log('Recorded grammar checksums in grammars/checksums.json.');
} else {
  if (!existsSync(record)) fail('grammars/checksums.json is missing.');
  const expected = JSON.parse(readFileSync(record, 'utf8')).files ?? {};
  const wrong = Object.keys(files).filter((name) => files[name] !== expected[name]);
  if (wrong.length > 0) fail(`Grammar checksum mismatch: ${wrong.join(', ')}`);
}

if (!check) {
  mkdirSync(outDirectory, { recursive: true });
  for (const source of SOURCES) {
    copyFileSync(join(root, 'node_modules', ...source.split('/')), join(outDirectory, source.split('/')[1]));
  }
  console.log(`Copied ${SOURCES.length} WASM files to ${out === undefined ? 'dist/grammars' : outDirectory}.`);
} else {
  console.log('Grammar checksums match.');
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
