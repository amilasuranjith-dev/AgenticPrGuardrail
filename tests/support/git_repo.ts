import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SETTINGS = [
  'user.name=Test',
  'user.email=test@example.invalid',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'core.hooksPath=/dev/null',
  'init.defaultBranch=main',
].flatMap((setting) => ['-c', setting]);

export class GitRepo {
  readonly dir: string;

  constructor(dir: string = mkdtempSync(join(tmpdir(), 'guardrail-test-'))) {
    this.dir = dir;
  }

  static create(): GitRepo {
    const repo = new GitRepo();
    repo.git('init', '--quiet');
    return repo;
  }

  git(...args: string[]): string {
    return execFileSync('git', [...SETTINGS, ...args], {
      cwd: this.dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    });
  }

  write(path: string, content: string | Uint8Array): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), content);
  }

  commit(path: string, content: string, message = 'change'): void {
    this.write(path, content);
    this.git('add', '-A');
    this.git('commit', '--quiet', '-m', message);
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
