import type { Result } from '../domain/result.js';

export interface PolicyDocument {
  readonly value: unknown;
  /** Line of a JSON pointer path such as `/layers/ui/allow`, or of its closest parent. */
  lineOf(pointer: string): number | null;
}

export interface PolicyReadError {
  readonly message: string;
  readonly line: number | null;
}

export type ReadPolicyDocument = (text: string) => Result<PolicyDocument, PolicyReadError>;
