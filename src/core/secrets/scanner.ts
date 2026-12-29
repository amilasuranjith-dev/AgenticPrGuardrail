import { isAllowed, isPlaceholderPassword } from './allow_list.js';
import { hasValidChecksum } from './checksum.js';
import { looksRandom, shannonEntropy } from './entropy.js';
import {
  DATABASE_URL,
  LITERAL_PATTERNS,
  PEM_BEGIN,
  PEM_END,
  SECRET_KEYWORD,
  TOKEN_PATTERNS,
  type SecretRuleId,
} from './patterns.js';

export interface SecretMatch {
  readonly ruleId: SecretRuleId;
  /** Offsets into the scanned text. */
  readonly start: number;
  readonly end: number;
  /** First line of the match, counted from 1. */
  readonly line: number;
  /** The variable that receives the secret, when one is visible. */
  readonly name: string | null;
  /** At most 4 characters of the secret, then stars. */
  readonly preview: string;
  readonly checksumVerified: boolean;
  /** True when a line had too many matches and is covered as a whole. */
  readonly bulk: boolean;
}

export const LONG_LINE = 5000;
export const WINDOW_OVERLAP = 1000;
export const MAX_MATCHES_PER_LINE = 100;

/** A PEM block without its end marker nearby is treated as unfinished. */
const MAX_PEM_LENGTH = 20_000;

interface Span {
  readonly ruleId: SecretRuleId;
  start: number;
  end: number;
  readonly checksumVerified: boolean;
}

export function mask(secret: string): string {
  // Showing 4 characters of a short password would show most of it.
  return `${secret.length >= 12 ? secret.slice(0, 4) : ''}****`;
}

class LineSpans {
  readonly spans: Span[] = [];

  get full(): boolean {
    return this.spans.length > MAX_MATCHES_PER_LINE;
  }

  add(ruleId: SecretRuleId, start: number, end: number, checksumVerified = false): void {
    if (!this.full) this.spans.push({ ruleId, start, end, checksumVerified });
  }
}

/** Splits a long line into fixed windows that overlap by more than the longest match. */
export function windows(line: string): Array<{ offset: number; text: string }> {
  if (line.length <= LONG_LINE) return [{ offset: 0, text: line }];
  const result: Array<{ offset: number; text: string }> = [];
  for (let offset = 0; offset < line.length; offset += LONG_LINE - WINDOW_OVERLAP) {
    result.push({ offset, text: line.slice(offset, offset + LONG_LINE) });
  }
  return result;
}

/** One pass over runs of token characters, so the cost is linear for any input. */
function findTokens(line: string, found: LineSpans): void {
  for (const run of line.matchAll(/[A-Za-z0-9_.-]{15,}/g)) {
    if (found.full) return;
    // No token or JWT part is shorter than this. It skips floods of dots without splitting them.
    if (!/[A-Za-z0-9_-]{6}/.test(run[0])) continue;
    const pieces = run[0].split('.');
    const offsets: number[] = [];
    let offset = run.index;
    for (const piece of pieces) {
      offsets.push(offset);
      offset += piece.length + 1;
    }

    for (let i = 0; i < pieces.length && !found.full; i += 1) {
      const piece = pieces[i] as string;
      const start = offsets[i] as number;

      const payload = pieces[i + 1];
      const signature = pieces[i + 2];
      if (
        piece.length >= 10 && piece.startsWith('eyJ') &&
        payload !== undefined && payload.length >= 6 && payload.startsWith('eyJ') &&
        signature !== undefined && signature.length >= 10
      ) {
        found.add('GR_SECRET_JWT', start, (offsets[i + 2] as number) + signature.length);
        i += 2;
        continue;
      }

      if (piece.length < 15) continue;
      const token = TOKEN_PATTERNS.find(
        (candidate) =>
          piece.length <= candidate.maxLength &&
          candidate.prefixes.some((prefix) => piece.startsWith(prefix)) &&
          candidate.pattern.test(piece),
      );
      if (!token || isAllowed(piece)) continue;
      if (token.checksum && !hasValidChecksum(piece)) continue;
      found.add(token.ruleId, start, start + piece.length, token.checksum === true);
    }
  }
}

function findUrls(line: string, found: LineSpans): void {
  const hasColonSlash = line.includes('://');
  const hasAccountKey = line.includes('AccountKey=');
  if (!hasColonSlash && !hasAccountKey) return;

  for (const { ruleId, pattern } of LITERAL_PATTERNS) {
    for (const match of line.matchAll(pattern)) {
      if (found.full) return;
      const secret = match[1] as string;
      const end = match.index + match[0].length;
      if (!isAllowed(secret)) found.add(ruleId, end - secret.length, end);
    }
  }

  if (!hasColonSlash) return;
  const seen = new Set<number>();
  for (const window of windows(line)) {
    if (!window.text.includes('://')) continue;
    for (const match of window.text.matchAll(DATABASE_URL)) {
      if (found.full) return;
      const password = match[1] as string;
      // The match ends with the password and one @.
      const end = window.offset + match.index + match[0].length - 1;
      if (seen.has(end) || isAllowed(password) || isPlaceholderPassword(password)) continue;
      seen.add(end);
      found.add('GR_SECRET_DATABASE_URL', end - password.length, end);
    }
  }
}

const MEMBER_ACCESS = /^[A-Za-z_]+(?:\.[A-Za-z_]+)+$/;

const WORD_TABLE = new Uint8Array(128);
const VALUE_TABLE = new Uint8Array(128);
for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-') {
  WORD_TABLE[ch.charCodeAt(0)] = 1;
}
for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/_.!@#$%^&*~-') {
  VALUE_TABLE[ch.charCodeAt(0)] = 1;
}

function isWordCode(code: number): boolean {
  return code < 128 && WORD_TABLE[code] === 1;
}

function isValueCode(code: number): boolean {
  return code < 128 && VALUE_TABLE[code] === 1;
}

/** Fast check for assignment value start right after '=' or ':' at `opPos`. */
function valueStartAfterOp(line: string, opPos: number, len: number): number {
  let i = opPos + 1;
  const c = line.charCodeAt(opPos);
  if (c === 61 && i < len && line.charCodeAt(i) === 62) i += 1; // '=>'
  else if (c === 58 && i < len && line.charCodeAt(i) === 61) i += 1; // ':='
  let ws = 0;
  while (i < len && ws < 10 && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) {
    i += 1;
    ws += 1;
  }
  if (i < len) {
    const q = line.charCodeAt(i);
    if (q === 34 || q === 39 || q === 96) i += 1;
  }
  return i;
}

const KEYWORD_TEST = new RegExp(SECRET_KEYWORD.source, 'i');

/** Secrets assigned to a name such as `apiKey`. Checks value length before keyword matching. */
function findAssignments(line: string, found: LineSpans): void {
  let nextEq = line.indexOf('=');
  let nextCol = line.indexOf(':');
  if (nextEq === -1 && nextCol === -1) return;
  const len = line.length;
  while ((nextEq !== -1 || nextCol !== -1) && !found.full) {
    let opPos: number;
    if (nextEq === -1 || (nextCol !== -1 && nextCol < nextEq)) {
      opPos = nextCol;
      nextCol = line.indexOf(':', opPos + 1);
    } else {
      opPos = nextEq;
      nextEq = line.indexOf('=', opPos + 1);
    }

    const start = valueStartAfterOp(line, opPos, len);
    let end = start;
    while (end < len && isValueCode(line.charCodeAt(end))) end += 1;
    for (let padding = 0; padding < 2 && end < len && line.charCodeAt(end) === 61; padding += 1) end += 1;

    if (end - start < 20 || (end < len && line.charCodeAt(end) === 40)) {
      continue;
    }

    // Walk back across optional whitespace and closing quote to find the identifier before '=' or ':'
    let nameEnd = opPos;
    let ws = 0;
    while (nameEnd > 0 && ws < 10 && (line.charCodeAt(nameEnd - 1) === 32 || line.charCodeAt(nameEnd - 1) === 9)) {
      nameEnd -= 1;
      ws += 1;
    }
    if (nameEnd > 0 && (line.charCodeAt(nameEnd - 1) === 34 || line.charCodeAt(nameEnd - 1) === 39)) {
      nameEnd -= 1;
    }
    let nameStart = nameEnd;
    while (nameStart > 0 && nameEnd - nameStart < 64 && isWordCode(line.charCodeAt(nameStart - 1))) {
      nameStart -= 1;
    }
    if (nextEq !== -1 && nextEq < end) nextEq = line.indexOf('=', end);
    if (nextCol !== -1 && nextCol < end) nextCol = line.indexOf(':', end);
    if (nameEnd <= nameStart) continue;

    const name = line.slice(nameStart, nameEnd);
    if (!KEYWORD_TEST.test(name)) continue;

    const value = line.slice(start, end);
    if (isAllowed(value) || MEMBER_ACCESS.test(value)) continue;

    if (/aws/i.test(name) && value.length === 40 && shannonEntropy(value) >= 3.5) {
      found.add('GR_SECRET_AWS_SECRET_KEY', start, end);
    } else if (looksRandom(value)) {
      found.add('GR_SECRET_GENERIC', start, end);
    }
  }
}

/** Joins overlapping spans. A provider match gives the rule, and the span covers both. */
function merge(spans: Span[]): Span[] {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const result: Span[] = [];
  for (const span of spans) {
    const last = result.at(-1);
    if (!last || span.start >= last.end) {
      result.push({ ...span });
    } else if (last.ruleId === 'GR_SECRET_GENERIC' && span.ruleId !== 'GR_SECRET_GENERIC') {
      result[result.length - 1] = { ...span, start: last.start, end: Math.max(last.end, span.end) };
    } else {
      last.end = Math.max(last.end, span.end);
    }
  }
  return result;
}

const NAME_BEFORE = /([A-Za-z_][\w-]{0,40})["']?[ \t]{0,5}(?:=>|:=|[:=])[ \t]{0,5}["'`]?$/;

function nameBefore(line: string, start: number, spans: readonly Span[]): string | null {
  const from = Math.max(0, start - 60);
  const match = NAME_BEFORE.exec(line.slice(from, start));
  if (!match) return null;
  const nameStart = from + match.index;
  const nameEnd = nameStart + (match[1] as string).length;
  // A name that is itself part of a secret must never be reported.
  if (spans.some((span) => span.start < nameEnd && span.end > nameStart)) return null;
  return match[1] as string;
}

function scanLine(line: string, offset: number, lineNumber: number): SecretMatch[] {
  const found = new LineSpans();
  findTokens(line, found);
  findUrls(line, found);
  findAssignments(line, found);
  if (found.spans.length === 0) return [];

  const bulk = found.full;
  const spans = merge(found.spans);
  const shown = bulk ? spans.slice(0, 1) : spans;
  return shown.map((span) => ({
    ruleId: span.ruleId,
    start: offset + (bulk ? 0 : span.start),
    end: offset + (bulk ? line.length : span.end),
    line: lineNumber,
    name: bulk ? null : nameBefore(line, span.start, spans),
    preview: mask(line.slice(span.start, span.end)),
    checksumVerified: span.checksumVerified,
    bulk,
  }));
}

/** Private key blocks can cover many lines, so they are found in the whole text. */
function findKeyBlocks(text: string): Array<{ start: number; end: number }> {
  const ends = [...text.matchAll(PEM_END)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const begin = new RegExp(PEM_BEGIN);
  const blocks: Array<{ start: number; end: number }> = [];
  let next = 0;

  for (let match = begin.exec(text); match; match = begin.exec(text)) {
    const bodyStart = match.index + match[0].length;
    while (next < ends.length && (ends[next] as { start: number }).start < bodyStart) next += 1;
    const close = ends[next];
    let end: number;
    if (close && close.start - bodyStart <= MAX_PEM_LENGTH) {
      end = close.end;
    } else {
      // No end marker: take the following lines that look like key data.
      const newline = text.indexOf('\n', bodyStart);
      const lineEnd = newline === -1 ? text.length : newline;
      end = lineEnd;
      while (end < text.length) {
        const following = text.indexOf('\n', end + 1);
        const stop = following === -1 ? text.length : following;
        const content = text.slice(end + 1, stop).trim();
        if (!/^(?:[A-Za-z0-9+/=]*|[A-Za-z-]{1,40}:.*)$/.test(content)) break;
        end = stop;
      }
      // A header alone, such as a constant in a parser, is not a key.
      const sample = text.slice(bodyStart, Math.min(end, bodyStart + 400));
      if (!/[A-Za-z0-9+/]{16}/.test(sample)) {
        begin.lastIndex = lineEnd;
        continue;
      }
    }
    blocks.push({ start: match.index, end });
    begin.lastIndex = end;
  }
  return blocks;
}

/**
 * The five steps, in this order for each detector: keyword or prefix filter, provider pattern,
 * checksum, entropy, and allow list.
 */
export function scanText(text: string): SecretMatch[] {
  const matches: SecretMatch[] = [];
  const blocks = findKeyBlocks(text);
  let block = 0;
  let lineStart = 0;
  let lineNumber = 1;

  while (lineStart <= text.length) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? text.length : newline;

    while (block < blocks.length && (blocks[block] as { end: number }).end <= lineStart) block += 1;
    const current = blocks[block];
    if (current && current.start < lineEnd) {
      if (current.start >= lineStart) {
        matches.push({
          ruleId: 'GR_SECRET_PRIVATE_KEY',
          start: current.start,
          end: current.end,
          line: lineNumber,
          name: null,
          preview: mask(text.slice(current.start, current.start + 12)),
          checksumVerified: false,
          bulk: false,
        });
      }
      // Lines touched by a key block are scanned only outside the block.
      const parts: Array<[number, number]> = [
        [lineStart, Math.max(lineStart, current.start)],
        [Math.min(lineEnd, current.end), lineEnd],
      ];
      for (const [from, to] of parts) {
        if (to > from) matches.push(...scanLine(text.slice(from, to), from, lineNumber));
      }
    } else if (lineEnd > lineStart) {
      matches.push(...scanLine(text.slice(lineStart, lineEnd), lineStart, lineNumber));
    }

    lineStart = lineEnd + 1;
    lineNumber += 1;
  }
  return matches.sort((a, b) => a.start - b.start);
}
