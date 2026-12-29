import { isWholeAmount } from './money.js';
import { err, ok, type Result } from './result.js';
import type { MicroUsd } from './types.js';

export type EntryState = 'reserved' | 'settled' | 'assumed_spent' | 'released';

export interface LedgerEntry {
  readonly id: number;
  readonly state: EntryState;
  readonly reserved: MicroUsd;
  /** What counts against the cap. */
  readonly amount: MicroUsd;
}

export interface LedgerError {
  readonly message: string;
}

/**
 * Every call is paid for before it is made. All methods are synchronous, so parallel sessions
 * cannot both take the same remaining money.
 */
export class Ledger {
  private readonly entries = new Map<number, LedgerEntry>();
  private total: MicroUsd = 0;
  private nextId = 1;

  constructor(readonly capMicroUsd: MicroUsd) {
    if (!isWholeAmount(capMicroUsd)) throw new RangeError('the cap is a whole number of micro_usd');
  }

  reserve(amount: MicroUsd): Result<number, LedgerError> {
    if (!isWholeAmount(amount)) return err({ message: 'a reservation is a whole number of micro_usd' });
    if (amount > this.remaining()) return err({ message: 'the reservation does not fit under the cap' });
    const id = this.nextId++;
    this.entries.set(id, { id, state: 'reserved', reserved: amount, amount });
    this.total += amount;
    return ok(id);
  }

  /** `null` means the real cost is unknown, so the whole reservation counts as spent. */
  settle(id: number, actual: MicroUsd | null): Result<void, LedgerError> {
    if (actual !== null && !isWholeAmount(actual)) return err({ message: 'a cost is a whole number of micro_usd' });
    return this.close(id, actual === null ? 'assumed_spent' : 'settled', actual);
  }

  /** Only for a call that was never sent. */
  release(id: number): Result<void, LedgerError> {
    return this.close(id, 'released', 0);
  }

  committed(): MicroUsd {
    return this.total;
  }

  remaining(): MicroUsd {
    return Math.max(0, this.capMicroUsd - this.total);
  }

  list(): readonly LedgerEntry[] {
    return [...this.entries.values()];
  }

  private close(id: number, state: EntryState, actual: MicroUsd | null): Result<void, LedgerError> {
    const entry = this.entries.get(id);
    if (entry === undefined || entry.state !== 'reserved') return err({ message: 'no open reservation with this id' });
    const amount = actual ?? entry.reserved;
    this.entries.set(id, { ...entry, state, amount });
    this.total += amount - entry.reserved;
    return ok(undefined);
  }
}
