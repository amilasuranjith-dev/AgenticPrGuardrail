// Proves that Git would not add private or local files, using a throwaway repository.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const FORBIDDEN = [
  '.env',
  '.env.local',
  'private.pem',
  'cache.db',
  'cache.db-wal',
  '.guardrail/cache.json',
  '.agent/rules/private.md',
  '.claude/settings.local.json',
  'AGENTS.md',
  'CLAUDE.md',
  'docs/plan.md',
];
const ALLOWED = ['.env.example', 'src/docs/readme.ts'];

const FORBIDDEN_TRACKED =
  /(^|\/)(\.agent|\.claude|\.guardrail)\/|^docs\/|(^|\/)(AGENTS|CLAUDE)\.md$|(^|\/)\.env(\.(?!example$)[^/]*)?$|\.db(-shm|-wal)?$|\.(pem|key)$/;

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

const problems = [];
const temp = mkdtempSync(join(tmpdir(), 'guardrail-ignore-'));

try {
  git(temp, ['init', '--quiet']);
  copyFileSync(join(root, '.gitignore'), join(temp, '.gitignore'));
  for (const file of [...FORBIDDEN, ...ALLOWED]) {
    const target = join(temp, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, 'placeholder\n');
  }
  // A global ignore file on this machine must not hide a gap in the repository rules.
  const listed = new Set(
    git(temp, ['-c', 'core.excludesFile=', 'ls-files', '--others', '--exclude-standard', '-z']).split('\0'),
  );
  for (const file of FORBIDDEN) {
    if (listed.has(file)) problems.push(`not ignored: ${file}`);
  }
  for (const file of ALLOWED) {
    if (!listed.has(file)) problems.push(`wrongly ignored: ${file}`);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}

// An ignore rule does not protect a file that Git already tracks.
for (const file of git(root, ['ls-files', '-z']).split('\0')) {
  if (file !== '' && FORBIDDEN_TRACKED.test(file)) problems.push(`forbidden path is tracked: ${file}`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('verify_ignored passed');
