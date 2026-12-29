import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { guardEvent } from '../../src/action/event_guard.js';
import { runAction } from '../../src/action/run.js';

const HEAD = 'c'.repeat(40);
const payload = {
  pull_request: {
    number: 7,
    merge_commit_sha: 'f'.repeat(40),
    head: { sha: HEAD, repo: { full_name: 'acme/app' } },
    base: { sha: 'b'.repeat(40) },
  },
};

const dir = mkdtempSync(join(tmpdir(), 'guardrail-event-'));
const eventPath = join(dir, 'event.json');
writeFileSync(eventPath, JSON.stringify(payload));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const guard = (eventName: string | undefined, text = JSON.stringify(payload)) =>
  guardEvent({ eventName, eventPath }, () => text);

describe('event guard', () => {
  it('takes the head of the pull request, not the merge commit', () => {
    const result = guard('pull_request');
    expect(result.ok && result.value).toEqual({
      number: 7,
      headSha: HEAD,
      baseSha: 'b'.repeat(40),
      headRepository: 'acme/app',
    });
  });

  it('refuses pull_request_target without reading anything', () => {
    let reads = 0;
    const result = guardEvent({ eventName: 'pull_request_target', eventPath }, () => `${++reads}`);
    expect(result.ok).toBe(false);
    expect(reads).toBe(0);
  });

  it.each(['push', 'issue_comment', 'workflow_run', 'schedule', undefined])('refuses the event %s', (name) => {
    expect(guard(name).ok).toBe(false);
  });

  it.each(['', '{', '{}', '{"pull_request":{"number":1}}'])('refuses the event file %j', (text) => {
    expect(guard('pull_request', text).ok).toBe(false);
  });

  it('refuses a missing event file', () => {
    const result = guardEvent({ eventName: 'pull_request', eventPath }, () => {
      throw new Error('ENOENT');
    });
    expect(result.ok).toBe(false);
  });

  it('exits 2 on pull_request_target before any input, key, or request', async () => {
    const asked = new Set<string>();
    const env = new Proxy<Record<string, string>>(
      {
        GITHUB_EVENT_NAME: 'pull_request_target',
        GITHUB_EVENT_PATH: eventPath,
        INPUT_GITHUB_TOKEN: 'token',
        INPUT_STRICT: 'false',
      },
      {
        get(target, name) {
          asked.add(String(name));
          return target[String(name)];
        },
      },
    );
    const errors: string[] = [];
    let requests = 0;
    const code = await runAction({
      env,
      write: () => {},
      writeError: (message) => errors.push(message),
      http: async () => {
        requests += 1;
        return new Response('{}');
      },
    });

    expect(code).toBe(2);
    expect(requests).toBe(0);
    expect([...asked].sort()).toEqual(['GITHUB_EVENT_NAME', 'GITHUB_EVENT_PATH']);
    expect(errors.join('\n')).toContain('pull_request_target');
  });
});
