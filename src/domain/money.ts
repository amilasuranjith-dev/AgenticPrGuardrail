import { err, ok, type Result } from './result.js';
import type { MicroUsd } from './types.js';

export const MICRO_USD_PER_USD = 1_000_000;
const TOKENS_PER_PRICE_UNIT = 1_000_000n;

export interface MoneyError {
  readonly message: string;
}

export interface ModelPrice {
  readonly inputMicroUsdPerMillion: MicroUsd;
  readonly cacheWriteMicroUsdPerMillion?: MicroUsd;
  readonly outputMicroUsdPerMillion: MicroUsd;
}

/** A price card entry as the policy writes it. */
export interface UsdPrice {
  readonly input_usd_per_million: number;
  readonly output_usd_per_million: number;
}

export const FREE: ModelPrice = { inputMicroUsdPerMillion: 0, outputMicroUsdPerMillion: 0 };

/** The only place a decimal amount is read. Everything after it is a whole number. */
export function usdToMicro(usd: number): Result<MicroUsd, MoneyError> {
  const micro = Math.round(usd * MICRO_USD_PER_USD);
  if (!Number.isSafeInteger(micro) || usd < 0) return err({ message: 'an amount must be zero or more' });
  return ok(micro);
}

export function isWholeAmount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Rounds up, so a cost is never counted lower than it is. */
export function tokenCost(tokens: number, microUsdPerMillion: MicroUsd): MicroUsd {
  if (!isWholeAmount(tokens) || !isWholeAmount(microUsdPerMillion)) {
    throw new RangeError('token counts and prices are whole numbers');
  }
  const product = BigInt(tokens) * BigInt(microUsdPerMillion);
  return Number((product + TOKENS_PER_PRICE_UNIT - 1n) / TOKENS_PER_PRICE_UNIT);
}

/**
 * An unknown price stops the call. A price of zero is only valid for a model on this machine,
 * which also needs no price card.
 */
export function priceFor(
  card: Readonly<Record<string, UsdPrice>> | undefined,
  model: string,
  local: boolean,
): Result<ModelPrice, MoneyError> {
  const entry = card !== undefined && Object.hasOwn(card, model) ? card[model] : undefined;
  if (entry === undefined) {
    return local ? ok(FREE) : err({ message: `no price is set for the model "${model}" in llm.models` });
  }
  const input = usdToMicro(entry.input_usd_per_million);
  const output = usdToMicro(entry.output_usd_per_million);
  if (!input.ok) return input;
  if (!output.ok) return output;
  if (!local && (input.value === 0 || output.value === 0)) {
    return err({ message: `a price of zero is only valid for a local model, not "${model}"` });
  }
  return ok({ inputMicroUsdPerMillion: input.value, outputMicroUsdPerMillion: output.value });
}
