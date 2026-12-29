import { describe, expect, it } from 'vitest';
import { renderFixedBody, renderInlineBody } from '../../../src/adapters/reporters/markdown.js';
import { planComments, type ExistingComment } from '../../../src/domain/comment_plan.js';
import { escapeInline } from '../../../src/domain/markdown.js';
import { finding } from '../../support/findings.js';

const BOT = 'github-actions[bot]';
const options = { botLogin: BOT };
const first = finding({});

const comment = (body: string, changes: Partial<ExistingComment> = {}): ExistingComment => ({
  id: 7,
  body,
  path: first.location.path,
  authorLogin: BOT,
  authorType: 'Bot',
  ...changes,
});
const open = comment(renderInlineBody(first, '0.1.0'));
const inDiff = finding({ location: { ...first.location, in_diff: true } });

describe('planComments', () => {
  it('creates once and then keeps, however often it runs', () => {
    expect(planComments([], [inDiff], options).create).toHaveLength(1);
    for (let run = 0; run < 5; run++) {
      const plan = planComments([open], [inDiff], options);
      expect(plan.create).toEqual([]);
      expect(plan.keep).toEqual([{ id: 7, fingerprint: first.fingerprint }]);
    }
  });

  it('closes a fixed finding, but not when the code was not checked', () => {
    expect(planComments([open], [], options).close).toEqual([{ id: 7, fingerprint: first.fingerprint }]);
    expect(planComments([open], [], { ...options, complete: false }).close).toEqual([]);
    const uncheckedPaths = new Set([first.location.path]);
    expect(planComments([open], [], { ...options, uncheckedPaths }).close).toEqual([]);
  });

  it('reopens a comment when a fixed finding comes back', () => {
    const closed = comment(renderFixedBody(first.fingerprint, 'f'.repeat(40), '0.1.0'));
    expect(planComments([closed], [inDiff], options).update).toHaveLength(1);
    expect(planComments([closed], [], options).close).toEqual([]);
  });

  it('follows a finding through a rename', () => {
    const renamed = finding({ fingerprint: 'b'.repeat(64) });
    const previousFingerprints = new Map([[renamed.fingerprint, first.fingerprint]]);
    const plan = planComments([open], [renamed], { ...options, previousFingerprints });
    expect(plan.update.map((item) => item.id)).toEqual([7]);
    expect(plan.create).toEqual([]);
    expect(plan.close).toEqual([]);
  });

  it('ignores a marker that a person or another bot copied', () => {
    for (const changes of [{ authorType: 'User', authorLogin: 'mallory' }, { authorLogin: 'other[bot]' }]) {
      const plan = planComments([comment(open.body, changes)], [inDiff], options);
      expect(plan.create).toHaveLength(1);
      expect(plan.close).toEqual([]);
    }
  });

  it('creates only inside the diff and inside the inline set', () => {
    const outside = finding({ location: { ...first.location, in_diff: false } });
    expect(planComments([], [outside], options).create).toEqual([]);
    expect(planComments([], [inDiff], { ...options, inline: new Set() }).create).toEqual([]);
  });
});

describe('escapeInline', () => {
  it('leaves no link, image, mention, or HTML', () => {
    const text = escapeInline('![x](http://evil.test) @octocat <img src=x> [y](javascript:1) www.evil.test');
    expect(text).not.toMatch(/(?<!\\)\[|(?<!\\)\]\(|<|@octocat|:\/\/|www\./);
  });
});
