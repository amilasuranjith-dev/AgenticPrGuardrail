import { ok, type Result } from '../../domain/result.js';
import type { ReportError, Reporter, RunReport } from '../../ports/reporter.js';

export class JsonReporter implements Reporter {
  private readonly write: (text: string) => void;

  constructor(write: (text: string) => void) {
    this.write = write;
  }

  async report(run: RunReport): Promise<Result<void, ReportError>> {
    this.write(`${JSON.stringify(run, null, 2)}\n`);
    return ok(undefined);
  }
}
