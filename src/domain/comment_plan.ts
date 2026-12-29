/** Decides what to do with inline comments. Pure: it reads nothing and posts nothing. */
import type { Finding } from './types.js';

export type MarkerState = 'open' | 'fixed';

export interface Marker {
  readonly fingerprint: string;
  readonly state: MarkerState;
  readonly version: string;
}

export interface ExistingComment {
  readonly id: number;
  readonly body: string;
  readonly path: string;
  readonly authorLogin: string;
  readonly authorType: string;
}

export interface PlanOptions {
  /** Only comments of this bot account carry markers that are believed. */
  readonly botLogin: string;
  /** The findings that may get a new comment. All open findings when left out. */
  readonly inline?: ReadonlySet<string>;
  readonly previousFingerprints?: ReadonlyMap<string, string>;
  /** False when some checks did not run: a missing finding then proves nothing. */
  readonly complete?: boolean;
  /** Files that were not checked in this run. */
  readonly uncheckedPaths?: ReadonlySet<string>;
}

export interface CommentPlan {
  readonly create: readonly Finding[];
  readonly update: readonly { readonly id: number; readonly finding: Finding }[];
  readonly close: readonly { readonly id: number; readonly fingerprint: string }[];
  readonly keep: readonly { readonly id: number; readonly fingerprint: string }[];
}

// Anchored at the start, so a marker quoted further down is not read.
const MARKER = /^<!-- guardrail:v1 fingerprint=([0-9a-f]{64}) state=(open|fixed) version=([0-9A-Za-z.+-]{1,32}) -->/;

export function formatMarker({ fingerprint, state, version }: Marker): string {
  return `<!-- guardrail:v1 fingerprint=${fingerprint} state=${state} version=${version} -->`;
}

export function parseMarker(body: string): Marker | null {
  const match = MARKER.exec(body);
  if (match === null) return null;
  return { fingerprint: match[1] as string, state: match[2] as MarkerState, version: match[3] as string };
}

export function planComments(
  existing: readonly ExistingComment[],
  findings: readonly Finding[],
  options: PlanOptions,
): CommentPlan {
  const ours = new Map<string, { readonly comment: ExistingComment; readonly state: MarkerState }>();
  for (const comment of existing) {
    if (comment.authorType !== 'Bot' || comment.authorLogin !== options.botLogin) continue;
    const marker = parseMarker(comment.body);
    if (marker === null || ours.has(marker.fingerprint)) continue;
    ours.set(marker.fingerprint, { comment, state: marker.state });
  }

  const create: Finding[] = [];
  const update: Array<CommentPlan['update'][number]> = [];
  const keep: Array<CommentPlan['keep'][number]> = [];
  const matched = new Set<number>();
  const planned = new Set<string>();

  for (const finding of findings) {
    const { fingerprint } = finding;
    if (planned.has(fingerprint)) continue;
    planned.add(fingerprint);

    const previous = options.previousFingerprints?.get(fingerprint);
    const same = ours.get(fingerprint);
    const found = same ?? (previous === undefined ? undefined : ours.get(previous));
    if (found !== undefined) {
      const { id } = found.comment;
      matched.add(id);
      // A suppressed finding was neither fixed nor new, so its comment stays as it is.
      const changed = same === undefined || found.state === 'fixed';
      if (changed && finding.disposition !== 'suppressed') update.push({ id, finding });
      else keep.push({ id, fingerprint });
      continue;
    }
    if (finding.disposition === 'suppressed' || !finding.location.in_diff) continue;
    if (options.inline === undefined || options.inline.has(fingerprint)) create.push(finding);
  }

  const close: Array<CommentPlan['close'][number]> = [];
  for (const [fingerprint, { comment, state }] of ours) {
    if (matched.has(comment.id)) continue;
    const checked = options.complete !== false && options.uncheckedPaths?.has(comment.path) !== true;
    if (state === 'open' && checked) close.push({ id: comment.id, fingerprint });
    else keep.push({ id: comment.id, fingerprint });
  }

  return { create, update, close, keep };
}
