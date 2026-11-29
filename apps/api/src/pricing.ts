/** US dollars per million tokens. */
export interface ModelPrice {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
}

/**
 * Price table keyed by model id. Haiku 4.5 figures (input 1, output 5, 5-minute cache write 1.25, cache read 0.10 USD
 * per million tokens) were checked on 2026-11-24 against https://platform.claude.com/docs/en/about-claude/pricing.
 * This is a LOCAL table: provider prices change, so it can go stale, and costs here are estimates from it, never
 * invoices. A model without an entry gets a null cost, never a guess.
 *
 * Hermes reports `tokens.input` as the TOTAL prompt tokens, cache reads and cache writes included. Evidence: in all 915 real
 * trials stored in experiments/1-3, input minus (cache_read + cache_write) is between 3 and 35 tokens (median 6), which is
 * what an uncached residue of a few tokens looks like, and never negative. Cache tokens are therefore billed at their own rates
 * and only the remainder at the input rate. (An earlier version of this file priced the cache tokens as input as well, which
 * overstated costs about fourfold; see docs/spike/FINDINGS.md. Not verified against an invoice.)
 */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  'claude-haiku-4-5': { inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 },
  // Same pricing page, checked 2026-11-24, prompts up to 100,000 tokens (a higher tier above that is not modelled; trials
  // here stay far below it). The page does not list API model ids; `claude-haiku-5-5` was confirmed by a real run through
  // Hermes v0.23.4 with provider `anthropic` on 2026-11-24 (the stored system/init event names that model).
  'claude-haiku-5-5': { inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125 },
};

export interface TokenCounts {
  /** Total prompt tokens as Hermes reports them: includes cacheRead and cacheWrite. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export function computeCost(tokens: TokenCounts, price: ModelPrice | null | undefined): number | null {
  if (!price) return null;
  const uncached = Math.max(0, tokens.input - tokens.cacheRead - tokens.cacheWrite);
  return (
    (uncached * price.inputPerM +
      tokens.output * price.outputPerM +
      tokens.cacheRead * price.cacheReadPerM +
      tokens.cacheWrite * price.cacheWritePerM) /
    1_000_000
  );
}
