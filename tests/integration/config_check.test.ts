import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runConfigCheck } from '../../src/cli/commands/config_check.js';
import type { CommandContext } from '../../src/cli/commands/context.js';
import { runExplain } from '../../src/cli/commands/explain.js';
import { runInit } from '../../src/cli/commands/init.js';

let dir: string;
let output: string;
let errors: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'guardrail-config-'));
  output = '';
  errors = '';
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function context(cwd: string = dir): CommandContext {
  return {
    cwd,
    write: (text) => void (output += text),
    writeError: (text) => void (errors += text),
  };
}

const policy = () => join(dir, '.guardrail.yml');

describe('init and config check', () => {
  it('accepts a folder without a policy', () => {
    expect(runConfigCheck(context())).toBe(0);
    expect(output).toContain('built-in defaults');
  });

  it('writes a valid starter policy and never overwrites it', () => {
    expect(runInit(context())).toBe(0);
    expect(runConfigCheck(context())).toBe(0);
    writeFileSync(policy(), 'version: 1\n');
    expect(runInit(context())).toBe(2);
    expect(readFileSync(policy(), 'utf8')).toBe('version: 1\n');
  });

  it('exits 2 with the line of the mistake', () => {
    writeFileSync(policy(), 'version: 1\nreviw: {}\n');
    expect(runConfigCheck(context())).toBe(2);
    expect(errors).toContain('.guardrail.yml:2:');
    expect(errors).toContain('Did you mean "review"?');
  });

  it('accepts our own policy', () => {
    expect(runConfigCheck(context(fileURLToPath(new URL('../..', import.meta.url))))).toBe(0);
    expect(output).toContain('is valid');
  });
});

describe('explain', () => {
  it('describes a rule', () => {
    expect(runExplain(context(), 'GR_ARCH_LAYER_VIOLATION')).toBe(0);
    expect(output).toContain('GR_ARCH_LAYER_VIOLATION:');
  });

  it('suggests a rule for a typo', () => {
    expect(runExplain(context(), 'GR_ARCH_LAYER_VIOLATON')).toBe(2);
    expect(errors).toContain('Did you mean "GR_ARCH_LAYER_VIOLATION"?');
  });
});
