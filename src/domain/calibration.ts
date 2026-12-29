import type { Finding } from '../generated/types.js';

/** Changes in log odds. A confidence value sent by a model is never an input. */
export const LOG_ODDS = {
  confirmed: 1.2,
  fullPath: 0.4,
  secondAnalyzer: 0.6,
  refuted: -2.0,
  unresolved: -0.8,
} as const;

const MIN = 0.001;
const MAX = 0.999;
/** A verdict from a cut context cannot use the highest band. */
const CUT_CONTEXT_CEILING = 0.79;

export interface CalibrationSignals {
  readonly prior: number;
  readonly verdict: Finding['verdict'];
  /** Both ends of the path from source to sink are known. */
  readonly fullPath: boolean;
  readonly secondAnalyzer: boolean;
  /** Part of the context was removed before the model saw it. */
  readonly cutContext: boolean;
  /** A guard was found whose effect is unknown. */
  readonly openGuard: boolean;
}

const clamp = (value: number): number => Math.min(MAX, Math.max(MIN, value));

export function calibrate(signals: CalibrationSignals): number {
  const prior = clamp(Number.isNaN(signals.prior) ? 0.5 : signals.prior);
  let odds = Math.log(prior / (1 - prior));
  if (signals.verdict === 'confirmed') odds += LOG_ODDS.confirmed;
  if (signals.verdict === 'refuted') odds += LOG_ODDS.refuted;
  if (signals.fullPath) odds += LOG_ODDS.fullPath;
  if (signals.secondAnalyzer) odds += LOG_ODDS.secondAnalyzer;
  if (signals.cutContext || signals.openGuard) odds += LOG_ODDS.unresolved;

  let confidence = clamp(1 / (1 + Math.exp(-odds)));
  const judged = signals.verdict !== 'not_verified' && signals.verdict !== 'not_required';
  if (signals.cutContext && judged) confidence = Math.min(confidence, CUT_CONTEXT_CEILING);
  return Math.round(confidence * 10_000) / 10_000;
}

export const confidenceBand = (confidence: number): Finding['confidence_band'] =>
  confidence >= 0.8 ? 'high' : confidence >= 0.6 ? 'medium' : 'low';
