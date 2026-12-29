import { Ledger } from '../../domain/ledger.js';
import { tokenCost, type ModelPrice } from '../../domain/money.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { MicroUsd } from '../../domain/types.js';

export const DOWNGRADE_LADDER = ['skip_discovery', 'signatures_only', 'critical_high_only', 'stop'] as const;
export type Downgrade = (typeof DOWNGRADE_LADDER)[number];

export interface BudgetLimits {
  readonly maxCostMicroUsd: MicroUsd;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
}

export interface CallEstimate {
  readonly inputTokens: number;
  readonly maxOutputTokens: number;
}

export interface Usage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export interface Reservation {
  readonly cost: number;
  readonly input: number;
  readonly output: number;
}

export interface BudgetRefusal {
  readonly downgrade: Downgrade;
  readonly message: string;
}

/** Ten percent on top of the estimate, rounded up, with whole numbers only. */
const withMargin = (tokens: number): number => Math.floor((tokens * 11 + 9) / 10);

/** Reserves the worst case cost and token use of each call before it is made. */
export class BudgetController {
  private readonly cost: Ledger;
  private readonly input: Ledger;
  private readonly output: Ledger;
  private step = 0;

  constructor(
    limits: BudgetLimits,
    private readonly price: ModelPrice,
  ) {
    this.cost = new Ledger(limits.maxCostMicroUsd);
    this.input = new Ledger(limits.maxInputTokens);
    this.output = new Ledger(limits.maxOutputTokens);
  }

  reserve(estimate: CallEstimate): Result<Reservation, BudgetRefusal> {
    if (this.stopped()) return err({ downgrade: 'stop', message: 'the budget is used up' });
    const inputTokens = withMargin(estimate.inputTokens);
    const inputPrice = Math.max(
      this.price.inputMicroUsdPerMillion,
      this.price.cacheWriteMicroUsdPerMillion ?? 0,
    );
    const worst =
      tokenCost(inputTokens, inputPrice) + tokenCost(estimate.maxOutputTokens, this.price.outputMicroUsdPerMillion);

    if (
      worst > this.cost.remaining() ||
      inputTokens > this.input.remaining() ||
      estimate.maxOutputTokens > this.output.remaining()
    ) {
      return err(this.downgrade());
    }
    const cost = this.cost.reserve(worst);
    const input = this.input.reserve(inputTokens);
    const output = this.output.reserve(estimate.maxOutputTokens);
    if (!cost.ok || !input.ok || !output.ok) return err(this.downgrade());
    return ok({ cost: cost.value, input: input.value, output: output.value });
  }

  /** Unknown usage keeps the full reservation. */
  settle(reservation: Reservation, usage: Usage | null): void {
    const inputTokens = usage?.inputTokens ?? null;
    const outputTokens = usage?.outputTokens ?? null;
    const actual =
      inputTokens === null || outputTokens === null
        ? null
        : tokenCost(inputTokens, this.price.inputMicroUsdPerMillion) +
          tokenCost(outputTokens, this.price.outputMicroUsdPerMillion);
    this.cost.settle(reservation.cost, actual);
    this.input.settle(reservation.input, inputTokens);
    this.output.settle(reservation.output, outputTokens);
  }

  /** Only for a call that was never sent. */
  release(reservation: Reservation): void {
    this.cost.release(reservation.cost);
    this.input.release(reservation.input);
    this.output.release(reservation.output);
  }

  spentMicroUsd(): MicroUsd {
    return this.cost.committed();
  }

  /** The steps taken so far, in order. */
  downgrades(): readonly Downgrade[] {
    return DOWNGRADE_LADDER.slice(0, this.step);
  }

  reached(level: Downgrade): boolean {
    return this.step > DOWNGRADE_LADDER.indexOf(level);
  }

  stopped(): boolean {
    return this.reached('stop');
  }

  private downgrade(): BudgetRefusal {
    const downgrade = DOWNGRADE_LADDER[this.step] ?? 'stop';
    this.step = Math.min(this.step + 1, DOWNGRADE_LADDER.length);
    return { downgrade, message: `the next call does not fit in the budget, so the step is ${downgrade}` };
  }
}
