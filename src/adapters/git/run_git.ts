import { execFile } from 'node:child_process';

export interface GitOutput {
  /** Null when git could not be started or was stopped. */
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
}

export type RunGit = (args: readonly string[]) => Promise<GitOutput>;

// Repository settings must never start a program.
const SAFE_CONFIG = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.autocrlf=false',
  'core.quotePath=true',
  'diff.external=',
  'diff.noprefix=false',
  'diff.mnemonicPrefix=false',
  'diff.suppressBlankEmpty=false',
  'protocol.ext.allow=never',
].flatMap((setting) => ['-c', setting]);

const MAX_OUTPUT = 256 * 1024 * 1024;

export function createRunGit(cwd: string): RunGit {
  return (args) =>
    new Promise((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
      delete env['GIT_EXTERNAL_DIFF'];
      const child = execFile(
        'git',
        ['--no-pager', ...SAFE_CONFIG, ...args],
        { cwd, env, encoding: 'buffer', maxBuffer: MAX_OUTPUT, windowsHide: true },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
          resolve({ code, stdout, stderr: stderr.toString('utf8') });
        },
      );
      child.stdin?.end();
    });
}
