import { DEFAULT_PRICES, computeCost } from './pricing';

describe('computeCost', () => {
  const haiku = DEFAULT_PRICES['claude-haiku-4-5'];
  it('treats input as the total prompt: cache tokens are billed at their own rates, only the rest at the input rate', () => {
    // 10,000 prompt tokens of which 6,000 cache read and 3,000 cache write leave 1,000 uncached
    const c = computeCost({ input: 10_000, output: 200, cacheRead: 6_000, cacheWrite: 3_000 }, haiku) as number;
    expect(c).toBeCloseTo((1_000 * 1 + 200 * 5 + 6_000 * 0.1 + 3_000 * 1.25) / 1e6, 12);
  });
  it('never goes negative when the cache counts exceed the input', () => {
    const c = computeCost({ input: 100, output: 0, cacheRead: 500, cacheWrite: 0 }, haiku) as number;
    expect(c).toBeCloseTo((500 * 0.1) / 1e6, 12);
  });
  it('is null without a price', () => {
    expect(computeCost({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, undefined)).toBeNull();
  });
});
