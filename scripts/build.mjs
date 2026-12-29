// Bundles the entry points that exist: dist/cli.js now, and the Action from T2.3.
// The CLI keeps the shebang line of its source file.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const candidates = {
  cli: 'src/cli/main.ts',
  action: 'src/action/main.ts',
  parse_worker: 'src/adapters/parser/parse_worker.ts',
};

// yaml is published as CommonJS and needs require() inside the ESM bundle.
const banner = {
  js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
};

const entryPoints = Object.fromEntries(
  Object.entries(candidates).filter(([, path]) => existsSync(new URL(path, new URL('..', import.meta.url)))),
);

if (Object.keys(entryPoints).length === 0) {
  console.log('build: no entry points yet, nothing to bundle');
} else {
  await build({
    absWorkingDir: root,
    entryPoints,
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner,
  });
  // Checks the grammar checksums and places the WASM files beside the bundle.
  await import('./copy_grammars.mjs');
}
