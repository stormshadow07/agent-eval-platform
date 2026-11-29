import { mulberry32 } from '../common/prng';
import {
  Cell,
  MIN_DIFFERING_TASKS,
  MIN_PAIRED_TASKS,
  compare,
  decideVerdict,
  holmAdjust,
  permutationTest,
  pooledRatio,
  summarize,
  tCdf,
  tQuantile,
  detectableShift,
  minAchievableP,
} from './stats';

/** Builds a task -> trials map of observations. */
const cells = (rows: Record<string, number[]>): Map<string, Cell> =>
  new Map(Object.entries(rows).map(([k, v]) => [k, v.map((x) => [x, 1] as const)]));
const task = (i: number) => `t${String(i).padStart(2, '0')}`;
const uniform = (n: number, f: (i: number) => number[]) => Object.fromEntries(Array.from({ length: n }, (_, i) => [task(i), f(i)]));
const verdictOf = (a: Map<string, Cell>, b: Map<string, Cell>, seed = 1) => {
  const c = compare(a, b, { seed, resamples: 2000 });
  return { c, verdict: decideVerdict(c, c.pValue) };
};

describe('Student t quantile (numerical, no dependency)', () => {
  it.each([
    [1, 12.706],
    [4, 2.776],
    [9, 2.262],
    [23, 2.069],
    [30, 2.042],
    [120, 1.98],
    [1e9, 1.96],
  ])('t(0.975, df=%d) = %d', (df, expected) => {
    expect(tQuantile(0.975, df)).toBeCloseTo(expected, 2);
  });
  it('is the inverse of the CDF, which is symmetric and 0.5 at 0', () => {
    expect(tCdf(0, 7)).toBeCloseTo(0.5, 12);
    expect(tCdf(tQuantile(0.975, 13), 13)).toBeCloseTo(0.975, 10);
    expect(tCdf(-1.3, 5) + tCdf(1.3, 5)).toBeCloseTo(1, 12);
  });
});

describe('permutationTest (exact)', () => {
  it('ignores tasks with no difference: exact above 20 tasks when at most 20 differ, same p-value as without them', () => {
    const d = [3, 1, -1, 2];
    const padded = [...d, ...Array(30).fill(0)];
    expect(permutationTest(padded, 1)).toEqual({ pValue: 6 / 16, method: 'exact', patterns: 16 });
  });
  it('matches the hand-computed p-value for 4 tasks, d = [3, 1, -1, 2]: 6 of 16 patterns, p = 0.375', () => {
    expect(permutationTest([3, 1, -1, 2], 1)).toEqual({ pValue: 6 / 16, method: 'exact', patterns: 16 });
  });
  it('matches the second hand-computed case, d = [1, 1, 1, 1]: only the two same-sign patterns, p = 2/16', () => {
    expect(permutationTest([1, 1, 1, 1], 1).pValue).toBe(2 / 16);
  });
  it('is 1 when nothing differs and never below 1 / 2^(n-1)', () => {
    expect(permutationTest([0, 0, 0, 0], 1).pValue).toBe(1);
    expect(permutationTest(Array(10).fill(1), 1).pValue).toBe(2 / 1024);
  });
  it('uses random flips beyond 20 tasks and reports the method', () => {
    const r = permutationTest(
      Array.from({ length: 21 }, (_, i) => (i % 2 ? 1 : -1)),
      3,
      2000,
    );
    expect(r.method).toBe('monte_carlo');
    expect(r.pValue).toBeGreaterThan(0.5);
    expect(permutationTest(Array(21).fill(1), 3, 2000).pValue).toBeCloseTo(1 / 2001, 6);
  });
});

describe('holmAdjust', () => {
  it('step-down adjusts and keeps the input order', () => {
    const a = holmAdjust([0.01, 0.04, 0.03]);
    expect(a[0]).toBeCloseTo(0.03);
    expect(a[2]).toBeCloseTo(0.06);
    expect(a[1]).toBeCloseTo(0.06);
    expect(holmAdjust([0.5])).toEqual([0.5]);
    expect(holmAdjust([0.9, 0.8])).toEqual([1, 1]);
  });
});

describe('summarize (per-configuration t-interval over tasks)', () => {
  it('uses the t quantile with n-1 degrees of freedom and clips to the metric range', () => {
    const cs = [...cells(uniform(10, (i) => [i % 2, 1, 1, 1])).values()]; // task means 0.75, 1, 0.75, 1, ... (10 tasks)
    const s = summarize(cs, [0, 1]);
    expect(s.estimate).toBeCloseTo(0.875);
    const sd = Math.sqrt((10 * 0.125 ** 2) / 9);
    const half = (2.262 * sd) / Math.sqrt(10);
    expect(s.lo).toBeCloseTo(0.875 - half, 2);
    expect(s.hi).toBeCloseTo(Math.min(1, 0.875 + half), 2);
    expect(summarize(cs).hi).toBeGreaterThan(0.875);
  });
  it('shows no interval below 8 tasks, only the estimate', () => {
    const seven = [...cells(uniform(7, (i) => [i % 2, 1])).values()];
    expect(summarize(seven, [0, 1])).toMatchObject({ lo: null, hi: null, tasks: 7 });
    expect(summarize(seven, [0, 1]).estimate).toBeGreaterThan(0);
    expect(summarize([...cells(uniform(8, (i) => [i % 2, 1])).values()], [0, 1]).lo).not.toBeNull();
  });
  it('has no interval with a single task, and an empty one is undefined', () => {
    expect(summarize([[[1, 1]]])).toMatchObject({ estimate: 1, lo: null, hi: null, tasks: 1 });
    expect(summarize([]).tasks).toBe(0);
  });
  it('pooledRatio is a plain figure: total cost over total passes', () => {
    expect(
      pooledRatio([
        [
          [2, 1],
          [2, 1],
          [2, 0],
        ],
        [[1, 1]],
      ]),
    ).toBeCloseTo(7 / 3);
    expect(pooledRatio([[[1, 0]]])).toBeNaN();
  });
});

describe('compare and decideVerdict: required and boundary cases', () => {
  it('identical data: effect 0, interval contains 0, no detectable difference', () => {
    const data = cells(uniform(10, (i) => [i % 2, 1, 0, 1, i % 3 === 0 ? 1 : 0]));
    const { c, verdict } = verdictOf(data, new Map(data));
    expect(c).toMatchObject({ effect: 0, lo: 0, hi: 0, pValue: 1, noVariation: true, nonZeroTasks: 0, detectableShift: null });
    expect(verdict).toBe('not_enough_data'); // nothing differs: no verdict is possible, not even "no difference"
  });

  it('every task identical in both arms (all pass, all fail): no variation, no verdict possible', () => {
    const { c, verdict } = verdictOf(cells(uniform(9, () => [1, 1, 1])), cells(uniform(9, () => [1, 1, 1])));
    expect(c.effect).toBe(0);
    expect(verdict).toBe('not_enough_data');
  });

  it('all-pass against all-fail: effect 1, verdict better (exact p = 2/2^8)', () => {
    const { c, verdict } = verdictOf(cells(uniform(8, () => [0, 0, 0])), cells(uniform(8, () => [1, 1, 1])));
    expect(c).toMatchObject({ effect: 1, lo: 1, hi: 1, pValue: 2 / 256, pairedTasks: 8 });
    expect(verdict).toBe('better');
    expect(verdictOf(cells(uniform(8, () => [1, 1, 1])), cells(uniform(8, () => [0, 0, 0]))).verdict).toBe('worse');
  });

  it('every task improves by the same amount: zero variation, interval is that amount, no precision claim', () => {
    const a = cells(uniform(10, (i) => [i % 2 ? 0.1 : 0.3]));
    const b = cells(uniform(10, (i) => [(i % 2 ? 0.1 : 0.3) + 0.4]));
    const { c, verdict } = verdictOf(a, b);
    expect(c.effect).toBeCloseTo(0.4);
    expect(c.lo).toBeCloseTo(0.4);
    expect(c.hi).toBeCloseTo(0.4);
    expect(c.noVariation).toBe(true);
    expect(c.detectableShift).toBeNull();
    expect(verdict).toBe('better');
  });

  it(`${MIN_PAIRED_TASKS - 3} tasks that all improve is "not enough data", not "better"`, () => {
    const { c, verdict } = verdictOf(cells(uniform(5, () => [0, 0])), cells(uniform(5, () => [1, 1])));
    expect(c.pairedTasks).toBe(5);
    expect(c.effect).toBe(1);
    expect(verdict).toBe('not_enough_data');
  });

  it('one repeat per task works', () => {
    const a = cells(uniform(12, (i) => [i % 3 === 0 ? 1 : 0]));
    const b = cells(uniform(12, (i) => [i % 2 === 0 ? 1 : 0]));
    const { c } = verdictOf(a, b);
    expect(c.pairedTasks).toBe(12);
    expect(Number.isFinite(c.lo)).toBe(true);
  });

  it('unequal repeats per task and per arm are fine: each task contributes its own mean', () => {
    const a = cells({ ...uniform(8, () => [0, 0, 1]), [task(0)]: [1] });
    const b = cells(uniform(8, (i) => (i % 2 ? [1, 1, 1, 1, 0] : [1, 0])));
    const { c } = verdictOf(a, b);
    expect(c.pairedTasks).toBe(8);
    expect(c.perTask.find((t) => t.taskId === task(0))).toMatchObject({ baseline: 1, other: 0.5 });
  });

  it('a task missing from one configuration is dropped from the pairing and counted', () => {
    const a = cells({ ...uniform(8, () => [0, 1]), onlyA: [1, 1] });
    const b = cells({ ...uniform(8, () => [1, 1]), onlyB1: [1], onlyB2: [0] });
    const { c } = verdictOf(a, b);
    expect(c).toMatchObject({ pairedTasks: 8, tasksOnlyInBaseline: 1, tasksOnlyInOther: 2 });
    expect(c.perTask.map((t) => t.taskId)).not.toContain('onlyA');
    expect(c.effect).toBeCloseTo(0.5);
  });

  it('the same seed gives identical results (Monte Carlo p-value above 20 differing tasks)', () => {
    const a = cells(uniform(72, (i) => [i % 2, (i + 1) % 2, 1, 0, i % 3 === 0 ? 1 : 0]));
    const b = cells(uniform(72, (i) => [1, i % 2, 1, (i + 1) % 2, i % 4 === 0 ? 1 : 0]));
    expect(compare(a, b, { seed: 5, resamples: 1000 })).toEqual(compare(a, b, { seed: 5, resamples: 1000 }));
    expect(compare(a, b, { seed: 5, resamples: 1000 }).pMethod).toBe('monte_carlo');
  });

  it('shows only the effect, no interval and no p-value, below 8 paired tasks', () => {
    const { c } = verdictOf(cells(uniform(7, () => [0, 0])), cells(uniform(7, (i) => [i % 2, 1])));
    expect(c).toMatchObject({ pairedTasks: 7, lo: null, hi: null, pValue: null });
    expect(c.effect).toBeGreaterThan(0);
  });

  it('clips the interval of a difference of proportions to [-1, +1]', () => {
    // 8 tasks: five +1, one 0, two -1 -> mean 0.375, sd about 0.92: the raw interval reaches beyond +1
    const a = cells({
      ...uniform(5, () => [0]),
      ...Object.fromEntries([
        ['x5', [0]],
        ['x6', [1]],
        ['x7', [1]],
      ]),
    });
    const b = cells({
      ...uniform(5, () => [1]),
      ...Object.fromEntries([
        ['x5', [0]],
        ['x6', [0]],
        ['x7', [0]],
      ]),
    });
    const raw = compare(a, b, { seed: 1, resamples: 500 });
    const clipped = compare(a, b, { seed: 1, resamples: 500, diffRange: [-1, 1] });
    expect(raw.hi as number).toBeGreaterThan(1);
    expect(clipped.hi).toBe(1);
    expect(clipped.lo as number).toBeGreaterThanOrEqual(-1);
  });

  describe('when no verdict is possible, and when the interval and the test disagree', () => {
    it('with fewer than 6 differing tasks no verdict is possible, the smallest reachable p is 2/2^k, and no detectable-effect figure is given', () => {
      // 24 tasks, only 2 differ (the shape of experiment 2)
      const a = cells(uniform(24, () => [1, 1, 1, 1, 1]));
      const b = cells({ ...uniform(24, () => [1, 1, 1, 1, 1]), [task(0)]: [0, 0, 0, 0, 0], [task(1)]: [1, 0, 1, 1, 1] });
      const c = compare(a, b, { seed: 3, detectable: true });
      expect(c.nonZeroTasks).toBe(2);
      expect(c.minAchievableP).toBe(0.5);
      expect(c.detectableShift).toBeNull();
      expect(decideVerdict(c, c.pValue)).toBe('not_enough_data');
      expect(minAchievableP(5)).toBe(2 / 32);
      expect(minAchievableP(MIN_DIFFERING_TASKS)).toBeLessThan(0.05);
      expect(minAchievableP(MIN_DIFFERING_TASKS - 1)).toBeGreaterThan(0.05);
      expect(minAchievableP(0)).toBe(1);
    });

    it('24 tasks, 4 go from 0 to 1: the t-interval excludes zero but the exact test does not reject, so the verdict is inconclusive', () => {
      const a = cells(uniform(24, () => [0, 0, 0, 0, 0]));
      const b = cells({
        ...uniform(24, () => [0, 0, 0, 0, 0]),
        ...Object.fromEntries([0, 1, 2, 3].map((i) => [task(i), [1, 1, 1, 1, 1]])),
      });
      const c = compare(a, b, { seed: 3, resamples: 5000 });
      expect(c.nonZeroTasks).toBe(4);
      expect(c.lo as number).toBeGreaterThan(0); // the interval excludes zero ...
      expect(c.pValue as number).toBeGreaterThan(0.05); // ... the permutation test cannot reject (smallest p with 4 tasks is 0.125)
      expect(c.pValue as number).toBeGreaterThan(0.09); // about 0.125 (Monte Carlo estimate)
      expect(c.minAchievableP).toBe(0.125);
      expect(decideVerdict(c, c.pValue)).toBe('inconclusive'); // the interval excludes zero, the test cannot reject
      // with 6 differing tasks the same disagreement can arise through the other route: interval excludes 0, p is above 0.05
      const six = decideVerdict({ pairedTasks: 24, effect: 0.2, lo: 0.01, hi: 0.4, nonZeroTasks: 6 }, 0.2);
      expect(six).toBe('inconclusive');
      expect(decideVerdict({ pairedTasks: 24, effect: 0.2, lo: -0.01, hi: 0.4, nonZeroTasks: 6 }, 0.01)).toBe('inconclusive'); // test rejects, interval includes 0
    });

    it('detectableShift: deterministic, null when not estimable, larger for noisier differences, and roughly in line with 2.8 x SE', () => {
      const quiet = Array.from({ length: 24 }, (_, i) => (i % 3 === 0 ? 0.2 : 0.0) + (i % 2 ? 0.05 : -0.05));
      const noisy = Array.from({ length: 24 }, (_, i) => (i % 3 === 0 ? 0.8 : 0.0) + (i % 2 ? 0.25 : -0.25));
      const q = detectableShift(quiet, 11, { sims: 150, flips: 300 }) as number;
      const nz = detectableShift(noisy, 11, { sims: 150, flips: 300 }) as number;
      expect(q).toBeGreaterThan(0);
      expect(nz).toBeGreaterThan(q);
      expect(detectableShift(quiet, 11, { sims: 150, flips: 300 })).toBe(q);
      const se = (xs: number[]) => {
        const m = xs.reduce((x, y) => x + y, 0) / xs.length;
        return Math.sqrt(xs.reduce((x, y) => x + (y - m) ** 2, 0) / (xs.length - 1) / xs.length);
      };
      expect(q).toBeGreaterThan(1.5 * se(quiet));
      expect(q).toBeLessThan(6 * se(quiet));
      expect(detectableShift([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1)).toBeNull(); // no variation
      expect(detectableShift([0.5, 0.4, 0, 0, 0, 0, 0, 0, 0, 0], 1)).toBeNull(); // only 2 differing tasks
      expect(detectableShift([0.1, -0.2, 0.3], 1)).toBeNull(); // fewer than 8 tasks
    });

    it('detectableShift really is the shift detected about 80% of the time: simulating at that shift gives power near 0.8', () => {
      const d = Array.from({ length: 12 }, (_, i) => (i % 2 ? 0.3 : -0.1) + (i % 5) * 0.04);
      const delta = detectableShift(d, 5, { sims: 300, flips: 300 }) as number;
      // independent check with another seed: shift the centred differences and apply the same rule
      const m = d.reduce((x, y) => x + y, 0) / d.length;
      const centred = d.map((x) => x - m);
      let hits = 0;
      const trials = 200;
      let seed = 99;
      const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
      for (let t = 0; t < trials; t++) {
        const sample = Array.from({ length: d.length }, () => (centred[Math.floor(rnd() * d.length)] as number) + delta);
        const pairs = sample.map((x) => ({ a: [[0, 1]] as Cell, b: [[x, 1]] as Cell }));
        const c = compare(new Map(pairs.map((p, i) => [task(i), p.a])), new Map(pairs.map((p, i) => [task(i), p.b])), {
          seed: t,
          resamples: 400,
        });
        if (decideVerdict(c, c.pValue) === 'better') hits++;
      }
      expect(hits / trials).toBeGreaterThan(0.65);
      expect(hits / trials).toBeLessThan(0.95);
    });
  });

  describe('decideVerdict', () => {
    const c = (lo: number, hi: number, effect = (lo + hi) / 2, pairedTasks = 24, nonZeroTasks = 10) => ({
      pairedTasks,
      effect,
      lo,
      hi,
      nonZeroTasks,
    });
    it('needs BOTH an adjusted p below 0.05 and an interval that excludes zero', () => {
      expect(decideVerdict(c(0.1, 0.4), 0.049)).toBe('better');
      expect(decideVerdict(c(-0.4, -0.1), 0.049)).toBe('worse');
      expect(decideVerdict(c(0.1, 0.4), 0.06)).toBe('inconclusive'); // interval excludes 0 but the test does not reject
      expect(decideVerdict(c(-0.05, 0.4), 0.01)).toBe('inconclusive'); // the test rejects but the interval includes 0
      expect(decideVerdict(c(-0.05, 0.4), 0.3)).toBe('no_detectable_difference'); // neither
      expect(decideVerdict(c(0.1, 0.4), 0.05)).toBe('inconclusive'); // p must be strictly below 0.05
    });
    it('is not_enough_data when fewer than 6 paired tasks differ, whatever the numbers say', () => {
      expect(decideVerdict(c(0.5, 0.9, 0.7, 24, 5), 0.001)).toBe('inconclusive'); // interval excludes 0, no p below 0.05 is reachable
      expect(decideVerdict(c(-0.1, 0.9, 0.4, 24, 5), 0.4)).toBe('not_enough_data'); // nothing to decide on
      expect(decideVerdict(c(0.5, 0.9, 0.7, 24, 6), 0.001)).toBe('better');
    });
    it('is not_enough_data below the minimum number of paired tasks, whatever the numbers say', () => {
      expect(decideVerdict(c(0.5, 0.9, 0.7, MIN_PAIRED_TASKS - 1), 0.001)).toBe('not_enough_data');
      expect(decideVerdict(c(0.5, 0.9, 0.7, MIN_PAIRED_TASKS), 0.001)).toBe('better');
    });
    it('lower-is-better metrics flip the wording, not the sign of the effect', () => {
      expect(decideVerdict(c(-0.4, -0.1), 0.01, false)).toBe('better');
    });
  });
});

describe('simulated calibration (two arms truly identical)', () => {
  const difficulty = (i: number, n: number) => 0.15 + 0.7 * (((i * 7919) % n) / Math.max(1, n - 1)); // spread of task difficulty
  const simulate = (seed: number, n: number, reps: number, pA: (i: number) => number, pB: (i: number) => number) => {
    const rng = mulberry32(seed);
    const draw = (p: number) => Array.from({ length: reps }, () => (rng() < p ? 1 : 0));
    return { a: cells(uniform(n, (i) => draw(pA(i)))), b: cells(uniform(n, (i) => draw(pB(i)))) };
  };
  const SIMS = 400;

  it.each([24, 8])('with %d tasks and 5 repeats the wrong better/worse verdict rate is at most 7%', (n) => {
    let wrong = 0;
    let intervalMisses = 0;
    for (let s = 0; s < SIMS; s++) {
      const { a, b } = simulate(
        1000 * n + s,
        n,
        5,
        (i) => difficulty(i, n),
        (i) => difficulty(i, n),
      );
      const c = compare(a, b, { seed: 7000 + s, resamples: 2000 });
      if (decideVerdict(c, c.pValue) === 'better' || decideVerdict(c, c.pValue) === 'worse') wrong++;
      if ((c.lo as number) > 0 || (c.hi as number) < 0) intervalMisses++;
    }
    const rate = wrong / SIMS;
    console.log(
      `null simulation, ${n} tasks x 5 repeats, ${SIMS} datasets: wrong verdict ${(rate * 100).toFixed(1)}%, interval excluded 0 in ${((intervalMisses / SIMS) * 100).toFixed(1)}%`,
    );
    expect(rate).toBeLessThanOrEqual(0.07);
  });

  it('power: a large true effect (+40 points on every task) gets "better" in nearly all datasets', () => {
    for (const [n, floor] of [
      [24, 0.97],
      [8, 0.5],
    ] as const) {
      let better = 0;
      const sims = 300;
      for (let s = 0; s < sims; s++) {
        const { a, b } = simulate(
          9000 + s,
          n,
          5,
          (i) => difficulty(i, n) * 0.5,
          (i) => difficulty(i, n) * 0.5 + 0.4,
        );
        const c = compare(a, b, { seed: s, resamples: 2000 });
        if (decideVerdict(c, c.pValue) === 'better') better++;
      }
      console.log(`power, true effect +40 points, ${n} tasks x 5 repeats: "better" in ${((better / sims) * 100).toFixed(1)}% of ${sims}`);
      expect(better / sims).toBeGreaterThanOrEqual(floor);
    }
  });
});
