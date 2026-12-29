import type { Result } from '../domain/result.js';
import type { Finding } from '../domain/types.js';

export interface SkippedFile {
  readonly path: string;
  readonly reason: string;
}

export interface RunReport {
  readonly runId: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly findings: readonly Finding[];
  readonly filesChanged: number;
  readonly filesChecked: number;
  readonly skipped: readonly SkippedFile[];
  readonly durationMs: number;
  readonly modelUsed: boolean;
  readonly policySource: string;
  readonly notes: readonly string[];
  /** Plain reasons why some checks did not run. */
  readonly degraded: readonly string[];
  /** For findings in renamed files: fingerprint now, to the one under the old path. */
  readonly previousFingerprints?: Readonly<Record<string, string>>;
  /** A check crashed, so a run without blocking findings must still end with an error. */
  readonly failed?: boolean;
}

export interface ReportError {
  readonly message: string;
}

export interface Reporter {
  report(run: RunReport): Promise<Result<void, ReportError>>;
}
