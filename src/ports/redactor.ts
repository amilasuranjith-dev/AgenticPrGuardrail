import type { Result } from '../domain/result.js';

export interface RedactionInput {
  readonly text: string;
  readonly origin: string;
}

export interface Redaction {
  /** Has the same number of lines as the input, so anchors stay valid. */
  readonly text: string;
  readonly placeholderCounts: Readonly<Record<string, number>>;
}

export interface RedactionError {
  readonly message: string;
}

export interface Redactor {
  redact(input: RedactionInput): Result<Redaction, RedactionError>;
}
