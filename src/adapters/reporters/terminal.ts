import { ok, type Result } from '../../domain/result.js';
import type { Finding } from '../../domain/types.js';
import type { ReportError, Reporter, RunReport } from '../../ports/reporter.js';

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const DISPOSITION_ORDER = ['blocking', 'advisory', 'suppressed'];

/** File names come from the repository and must not control the terminal. */
function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?');
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

function compare(a: Finding, b: Finding): number {
  return (
    DISPOSITION_ORDER.indexOf(a.disposition) - DISPOSITION_ORDER.indexOf(b.disposition) ||
    SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
    a.location.path.localeCompare(b.location.path) ||
    a.location.start_line - b.location.start_line
  );
}

export function formatTerminal(run: RunReport): string {
  const lines: string[] = [];
  for (const finding of [...run.findings].sort(compare)) {
    const where = `${clean(finding.location.path)}:${finding.location.start_line}`;
    const advice = finding.disposition === 'blocking' ? '' : ` (${finding.disposition})`;
    lines.push(
      `${where}  ${finding.severity.toUpperCase()}  ${finding.title}${advice}`,
      `  Found: ${clean(finding.evidence[0]?.snippet ?? '')}  Confidence ${finding.confidence.toFixed(2)}  Origin ${finding.origin}`,
      `  Why: ${finding.message}`,
      `  Fix: ${finding.remediation.summary}`,
      '',
    );
  }

  const blocking = run.findings.filter((finding) => finding.disposition === 'blocking').length;
  const other = run.findings.length - blocking;
  const summary =
    run.findings.length === 0
      ? 'No findings in the checked categories.'
      : `${plural(blocking, 'blocking finding')}${other > 0 ? `, ${other} advisory` : ''}.`;
  const nothing = run.filesChanged === 0 ? 'Nothing to check: no changes found. ' : '';
  const seconds = (run.durationMs / 1000).toFixed(1);
  const model = run.modelUsed ? 'A model checked open questions.' : 'No model was used.';
  lines.push(
    `${nothing}${summary} ${plural(run.filesChecked, 'file')} checked in ${seconds} s. ${model}`,
    `Policy: ${run.policySource}.`,
    ...run.notes,
  );
  for (const file of run.skipped) lines.push(`Skipped ${clean(file.path)} (${file.reason}).`);
  for (const reason of run.degraded) lines.push(`Degraded: ${reason}`);
  return `${lines.join('\n')}\n`;
}

export class TerminalReporter implements Reporter {
  private readonly write: (text: string) => void;

  constructor(write: (text: string) => void) {
    this.write = write;
  }

  async report(run: RunReport): Promise<Result<void, ReportError>> {
    this.write(formatTerminal(run));
    return ok(undefined);
  }
}
