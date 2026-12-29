/** Markdown for the job summary, the check run, and inline comments. All outside text is escaped. */
import { formatMarker } from '../../domain/comment_plan.js';
import { codeBlock, escapeInline } from '../../domain/markdown.js';
import type { Finding } from '../../domain/types.js';
import type { RunReport } from '../../ports/reporter.js';

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 } as const;
const MAX_SUMMARY_FINDINGS = 100;
const MAX_LISTED_NOTES = 20;
// GitHub refuses a check run summary or comment above 65,535 characters.
const MAX_SUMMARY_CHARS = 60_000;

export function renderInlineBody(finding: Finding, version: string): string {
  const snippet = finding.evidence[0]?.snippet;
  return [
    formatMarker({ fingerprint: finding.fingerprint, state: 'open', version }),
    `**${escapeInline(finding.title)}** (${finding.severity}, ${finding.disposition}, confidence ${finding.confidence.toFixed(2)})`,
    escapeInline(finding.message),
    ...(snippet === undefined ? [] : [codeBlock(snippet.slice(0, 600))]),
    `**Fix:** ${escapeInline(finding.remediation.summary)}`,
    `Rule ${escapeInline(finding.rule_id)}`,
  ].join('\n\n');
}

export function renderFixedBody(fingerprint: string, headSha: string, version: string): string {
  return [
    formatMarker({ fingerprint, state: 'fixed', version }),
    `Fixed in ${escapeInline(headSha.slice(0, 12))}.`,
  ].join('\n\n');
}

const location = (finding: Finding): string =>
  `${escapeInline(finding.location.path)}:${finding.location.start_line}`;

function findingLine(finding: Finding): string {
  return `* **${finding.severity}** ${finding.disposition}: ${escapeInline(finding.title)} at ${location(finding)}`;
}

function section(title: string, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const shown = lines.slice(0, MAX_LISTED_NOTES).map((line) => `* ${escapeInline(line)}`);
  if (lines.length > shown.length) shown.push(`* and ${lines.length - shown.length} more`);
  return [`### ${title}`, shown.join('\n')];
}

export function renderSummary(report: RunReport): string {
  const open = report.findings
    .filter((finding) => finding.disposition !== 'suppressed')
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const blocking = open.filter((finding) => finding.disposition === 'blocking').length;
  const suppressed = report.findings.filter((finding) => finding.suppression !== null).length;
  const listed = open.slice(0, MAX_SUMMARY_FINDINGS);

  const parts = [
    '## AgenticPrGuardrail',
    open.length === 0
      ? 'No findings in the checked categories.'
      : `${open.length} finding(s), ${blocking} blocking.`,
    ...(listed.length === 0 ? [] : [listed.map(findingLine).join('\n')]),
    ...(open.length > listed.length ? [`${open.length - listed.length} more finding(s) are not listed.`] : []),
    ...(suppressed === 0 ? [] : [`${suppressed} finding(s) are suppressed.`]),
    `Checked ${report.filesChecked} of ${report.filesChanged} changed file(s).`,
    ...section('Notes', report.notes),
    ...section('Checks that did not run', report.degraded),
  ];
  return parts.join('\n\n').slice(0, MAX_SUMMARY_CHARS);
}
