import type { Result } from '../domain/result.js';
import type { Finding } from '../domain/types.js';

export interface RunReport {
  readonly runId: string;
  readonly findings: readonly Finding[];
  readonly filesChecked: number;
  readonly durationMs: number;
  readonly modelUsed: boolean;
  /** Plain reasons why some checks did not run. */
  readonly degraded: readonly string[];
}

export interface ReportError {
  readonly message: string;
}

export interface Reporter {
  report(run: RunReport): Promise<Result<void, ReportError>>;
}
