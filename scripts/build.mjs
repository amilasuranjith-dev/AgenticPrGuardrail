// Bundles the entry points that exist. The CLI arrives in T1.4 and the Action in T2.3.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const candidates = { cli: 'src/cli/main.ts', action: 'src/action/main.ts' };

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
  });
}
