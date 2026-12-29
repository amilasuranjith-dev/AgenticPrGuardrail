import { describe, expect, it } from 'vitest';
import { Ledger } from '../../../src/domain/ledger.js';
import { priceFor, tokenCost, usdToMicro } from '../../../src/domain/money.js';

describe('money', () => {
  it('reads an amount into whole micro_usd', () => {
    expect(usdToMicro(0.15)).toEqual({ ok: true, value: 150_000 });
    expect(usdToMicro(-1).ok).toBe(false);
    expect(usdToMicro(Number.NaN).ok).toBe(false);
  });

  it('rounds a token cost up and refuses fractions', () => {
    expect(tokenCost(1, 1)).toBe(1);
    expect(tokenCost(1_000_000, 3_000_000)).toBe(3_000_000);
    expect(() => tokenCost(1.5, 1)).toThrow();
  });

  it('stops on an unknown price and allows zero only on this machine', () => {
    const card = { free: { input_usd_per_million: 0, output_usd_per_million: 0 } };
    expect(priceFor(card, 'other', false).ok).toBe(false);
    expect(priceFor(card, 'constructor', false).ok).toBe(false);
    expect(priceFor(card, 'free', false).ok).toBe(false);
    expect(priceFor(card, 'free', true).ok).toBe(true);
    expect(priceFor(undefined, 'qwen', true).ok).toBe(true);
  });
});

describe('ledger', () => {
  it('never reserves past the cap', () => {
    const ledger = new Ledger(100);
    expect(ledger.reserve(60).ok).toBe(true);
    expect(ledger.reserve(41).ok).toBe(false);
    expect(ledger.reserve(40).ok).toBe(true);
    expect(ledger.remaining()).toBe(0);
  });

  it('settles, releases, and keeps the full amount when usage is unknown', () => {
    const ledger = new Ledger(300);
    const ids = [ledger.reserve(100), ledger.reserve(100), ledger.reserve(100)].map((r) => (r.ok ? r.value : 0));
    ledger.settle(ids[0]!, 30);
    ledger.settle(ids[1]!, null);
    ledger.release(ids[2]!);
    expect(ledger.committed()).toBe(130);
    expect(ledger.list().map((e) => e.state)).toEqual(['settled', 'assumed_spent', 'released']);
    expect(ledger.settle(ids[0]!, 1).ok).toBe(false);
  });

  it('takes only whole amounts', () => {
    expect(new Ledger(10).reserve(0.5).ok).toBe(false);
    expect(() => new Ledger(1.5)).toThrow();
  });
});
