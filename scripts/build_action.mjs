// Bundles the GitHub Action so that it runs with no install step. The same sources give the same bytes.
//   node scripts/build_action.mjs [outdir]   (default: dist)
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const outdir = resolve(root, process.argv[2] ?? 'dist');

// yaml is published as CommonJS and needs require() inside the ESM bundle.
const banner = {
  js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
};

await build({
  absWorkingDir: root,
  entryPoints: {
    action: 'src/action/main.ts',
    parse_worker: 'src/adapters/parser/parse_worker.ts',
  },
  outdir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner,
});

// Checks the grammar checksums and places the WASM files beside the bundle.
execFileSync(
  process.execPath,
  [join(root, 'scripts', 'copy_grammars.mjs'), `--out=${join(outdir, 'grammars')}`],
  { stdio: 'inherit' },
);
