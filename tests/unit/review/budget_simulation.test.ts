import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BudgetController, type Reservation } from '../../../src/core/review/budget_controller.js';

const CAP = 150_000;
const PRICE = { inputMicroUsdPerMillion: 3_000_000, outputMicroUsdPerMillion: 15_000_000 };
const LIMITS = { maxCostMicroUsd: CAP, maxInputTokens: 10_000_000, maxOutputTokens: 1_000_000 };

const call = fc.record({
  inputTokens: fc.integer({ min: 0, max: 20_000 }),
  maxOutputTokens: fc.integer({ min: 1, max: 4_000 }),
  outcome: fc.constantFrom('used', 'unknown', 'not_sent'),
  usedPercent: fc.integer({ min: 0, max: 100 }),
  settleLater: fc.boolean(),
});

describe('budget', () => {
  it('never passes the cap in 1,000 runs with parallel calls, retries, and errors', () => {
    fc.assert(
      fc.property(fc.array(call, { minLength: 1, maxLength: 80 }), (calls) => {
        const budget = new BudgetController(LIMITS, PRICE);
        const open: (() => void)[] = [];
        for (const each of calls) {
          const reserved = budget.reserve(each);
          if (reserved.ok) {
            const reservation: Reservation = reserved.value;
            const finish = (): void => {
              if (each.outcome === 'not_sent') budget.release(reservation);
              else if (each.outcome === 'unknown') budget.settle(reservation, null);
              else {
                budget.settle(reservation, {
                  inputTokens: Math.floor((each.inputTokens * each.usedPercent) / 100),
                  outputTokens: Math.floor((each.maxOutputTokens * each.usedPercent) / 100),
                });
              }
            };
            if (each.settleLater) open.push(finish);
            else finish();
          }
          expect(budget.spentMicroUsd()).toBeLessThanOrEqual(CAP);
        }
        for (const finish of open) finish();
        expect(budget.spentMicroUsd()).toBeLessThanOrEqual(CAP);
      }),
      { numRuns: 1_000 },
    );
  });

  it('walks the fixed downgrade ladder and then stops', () => {
    const budget = new BudgetController({ ...LIMITS, maxCostMicroUsd: 10_000 }, PRICE);
    for (let i = 0; i < 6; i++) budget.reserve({ inputTokens: 6_000, maxOutputTokens: 800 });
    expect(budget.downgrades()).toEqual(['skip_discovery', 'signatures_only', 'critical_high_only', 'stop']);
    expect(budget.stopped()).toBe(true);
  });

  it('keeps the full reservation when usage is unknown', () => {
    const budget = new BudgetController(LIMITS, PRICE);
    const reserved = budget.reserve({ inputTokens: 1_000, maxOutputTokens: 100 });
    if (!reserved.ok) throw new Error('expected a reservation');
    const before = budget.spentMicroUsd();
    budget.settle(reserved.value, null);
    expect(budget.spentMicroUsd()).toBe(before);
    expect(before).toBe(3_300 + 1_500);
  });
});
