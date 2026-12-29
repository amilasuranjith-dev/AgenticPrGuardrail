import { err, ok, type Result } from '../../domain/result.js';
import type { Verdict } from '../../domain/types.js';
import { validateVerdict } from '../../generated/validators.js';
import type { Anchor, AnchorBook } from '../context/pack_builder.js';
import { containsSecret } from '../egress/second_scan.js';

export type EvidenceRole = Verdict['evidence'][number]['role'];

export interface GroundedEvidence {
  readonly anchor: Anchor;
  readonly role: EvidenceRole;
}

export interface CheckedVerdict {
  readonly candidateId: string;
  readonly verdict: Verdict['verdict'];
  readonly reason: string;
  readonly evidence: readonly GroundedEvidence[];
  readonly remediation: string;
  readonly exampleAfter: string | null;
}

export interface CheckError {
  readonly message: string;
}

const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;
const DANGEROUS =
  /\b(?:eval|exec|execSync|spawn|system|Function)\s*\(|child_process|innerHTML|subprocess|pickle\.loads|verify\s*=\s*False|rejectUnauthorized\s*:\s*false/i;

/** Model prose is shown to people, so it loses markup, links, mentions, and hidden characters. */
export function cleanText(text: string): string {
  const cleaned = text
    .replace(HIDDEN, '')
    .replace(/!\[[^\]]{0,300}\]\([^)]{0,600}\)/g, '')
    .replace(/\[([^\]]{0,300})\]\([^)]{0,600}\)/g, '$1')
    .replace(/<[^<>]{0,600}>/g, '')
    .replace(/\b(?:(?:https?|ftp):\/\/|(?:data|javascript|mailto):|www\.)[^\s)]{1,600}/gi, '[link removed]')
    .replace(/(?<![\w.])@(?=[\w-])/g, '')
    .trim();
  return containsSecret(cleaned) ? '[removed: it looked like a secret]' : cleaned;
}

function cleanExample(example: string | undefined): string | null {
  if (example === undefined) return null;
  const cleaned = example.replace(HIDDEN, '');
  return cleaned.trim() === '' || containsSecret(cleaned) || DANGEROUS.test(cleaned) ? null : cleaned;
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The checks run in this order: shape, anchor, quote, safety. */
export function checkVerdict(
  raw: unknown,
  candidateIds: ReadonlySet<string>,
  book: AnchorBook,
): Result<CheckedVerdict, CheckError> {
  const shape = validateVerdict(raw);
  if (!shape.ok) return err({ message: 'the verdict does not match the schema' });
  const value = raw as Verdict;
  if (!candidateIds.has(value.candidate_id)) return err({ message: 'no candidate has this candidate_id' });

  const evidence: GroundedEvidence[] = [];
  for (const item of value.evidence) {
    const anchor = book.get(item.anchor_id);
    const quote = squash(item.quote);
    if (anchor === undefined || quote.length < 3 || !squash(anchor.text).includes(quote)) continue;
    evidence.push({ anchor, role: item.role });
  }

  let verdict = value.verdict;
  let reason = cleanText(value.reason);
  const invented = evidence.length < value.evidence.length;
  const unproven =
    evidence.length === 0 ||
    (value.evidence.some((e) => e.role === 'missing_control') && value.checked_locations.length === 0);
  if (verdict !== 'uncertain' && (invented || unproven)) {
    verdict = 'uncertain';
    reason = 'The model answer could not be checked against the code.';
  }

  return ok({
    candidateId: value.candidate_id,
    verdict,
    reason,
    evidence,
    remediation: cleanText(value.remediation_summary),
    exampleAfter: cleanExample(value.example_after),
  });
}
