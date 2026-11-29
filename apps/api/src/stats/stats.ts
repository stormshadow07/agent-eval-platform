/**
 * Statistics for comparing agent configurations (PLAN section 7, as corrected on 2026-11-24 after review).
 * Pure functions: no I/O, no clock, no global state. Randomness (the Monte Carlo permutation test beyond 20 tasks) comes from
 * a seeded PRNG, so the same data and seed always give the same answer.
 *
 * THE UNIT OF ANALYSIS IS THE TASK. A "cell" is the list of trials of one task under one configuration; its mean is that
 * task's value m(t,c). Trials of one task are correlated (the task is easy or hard whatever the configuration), so they are
 * never treated as independent observations: everything below works on the per-task means, or on per-task differences d(t).
 *
 * - Interval for a paired mean effect: the paired t-interval, mean(d) +/- t(0.975, n-1) * sd(d) / sqrt(n). A percentile
 *   bootstrap over a small number of tasks is too narrow (measured: wrong "better"/"worse" verdicts in 6-14% of runs with two
 *   identical arms), the t-interval is the standard correction and accounts for estimating sd from few tasks.
 * - p-value: the exact two-sided sign-flip (paired permutation) test, Monte Carlo beyond 20 tasks. Unchanged.
 * - Verdict (pass rate only): see `decideVerdict`.
 */
import { mulberry32 } from '../common/prng';

/** One trial's contribution: (numerator, denominator). A plain mean metric uses (value, 1). */
export type Obs = readonly [num: number, den: number];
export type Cell = readonly Obs[];
/** `mean`: mean over tasks of the per-task mean. `ratio`: pooled sum(num)/sum(den), a plain figure with no interval. */
export type Kind = 'mean' | 'ratio';

export const DEFAULT_RESAMPLES = 10_000;
/** Exact enumeration up to this many paired tasks, random sign flips beyond. */
export const EXACT_MAX_TASKS = 20;
/** No verdict with fewer paired tasks than this. */
export const MIN_PAIRED_TASKS = 8;
export const ALPHA = 0.05;
/**
 * A verdict needs at least this many paired tasks whose difference is not zero. With k such tasks the smallest p-value the exact
 * sign-flip test can give is 2 / 2^k, which is 0.0625 for k = 5 (above 0.05) and 0.03125 for k = 6.
 */
export const MIN_DIFFERING_TASKS = 6;

// ---------------------------------------------------------------------------------------------------------------------
// Student t quantile, numerically (no dependency): regularised incomplete beta by continued fraction, then bisection.
// ---------------------------------------------------------------------------------------------------------------------
function logGamma(x: number): number {
  const c = [76.1800917294715, -86.5053203294168, 24.0140982408309, -1.23173957245015, 1.20865097386618e-3, -5.395239384953e-6];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  return -tmp + Math.log((Math.sqrt(2 * Math.PI) * ser) / x);
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

/** Regularised incomplete beta function I_x(a, b). */
function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betaContinuedFraction(a, b, x)) / a : 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

/** CDF of Student's t with `df` degrees of freedom. */
export function tCdf(t: number, df: number): number {
  const tail = 0.5 * incompleteBeta(df / (df + t * t), df / 2, 0.5);
  return t > 0 ? 1 - tail : tail;
}

/** The p-quantile of Student's t (p in (0.5, 1)), by bisection on the CDF. */
export function tQuantile(p: number, df: number): number {
  if (df > 1e7) return 1.959963984540054; // the normal limit for p = 0.975
  let lo = 0;
  let hi = 1;
  while (tCdf(hi, df) < p) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
export const t975 = (df: number) => tQuantile(1 - ALPHA / 2, df);

// ---------------------------------------------------------------------------------------------------------------------

const mean = (x: readonly number[]) => x.reduce((a, b) => a + b, 0) / x.length;
function sampleSd(x: readonly number[]): number {
  if (x.length < 2) return NaN;
  const m = mean(x);
  return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1));
}

/** Per-task value of a cell: the mean of (num/den) over... for `mean` metrics this is simply the mean of the trials. */
export function cellMean(cell: Cell): number {
  let num = 0;
  let den = 0;
  for (const o of cell) {
    num += o[0];
    den += o[1];
  }
  return num / den;
}

export interface Interval {
  estimate: number;
  /** Null when the interval cannot be computed (fewer than 2 tasks). */
  lo: number | null;
  hi: number | null;
  tasks: number;
}

/**
 * A configuration's summary: the mean over tasks of the per-task mean, with a t-interval over the tasks, clipped to the
 * metric's range where it has one (a pass rate cannot be below 0 or above 1).
 */
export function summarize(cells: readonly Cell[], clip?: readonly [number, number | null]): Interval {
  const means = cells.map(cellMean);
  const n = means.length;
  if (n === 0) return { estimate: NaN, lo: null, hi: null, tasks: 0 };
  const est = mean(means);
  // No interval below MIN_PAIRED_TASKS tasks: a t-interval from so few tasks would look more certain than it is.
  if (n < MIN_PAIRED_TASKS) return { estimate: est, lo: null, hi: null, tasks: n };
  const half = (t975(n - 1) * sampleSd(means)) / Math.sqrt(n);
  const clampv = (v: number) => (clip ? Math.min(clip[1] ?? Infinity, Math.max(clip[0], v)) : v);
  return { estimate: est, lo: clampv(est - half), hi: clampv(est + half), tasks: n };
}

/** The pooled ratio sum(num)/sum(den) over every trial of every task; a plain figure, no interval. NaN if den is 0. */
export function pooledRatio(cells: readonly Cell[]): number {
  let num = 0;
  let den = 0;
  for (const c of cells) for (const o of c) [num, den] = [num + o[0], den + o[1]];
  return den === 0 ? NaN : num / den;
}

export interface Pair {
  taskId: string;
  baseline: Cell;
  other: Cell;
}

export interface PermutationResult {
  pValue: number;
  method: 'exact' | 'monte_carlo';
  /** Number of sign patterns (exact) or random flips (monte_carlo) used. */
  patterns: number;
}

/**
 * Two-sided sign-flip (paired permutation) test of "no difference between the configurations" on the per-task means.
 * Under that null, within each task the two configurations are exchangeable, so swapping them in any subset of tasks gives
 * an equally likely dataset; a swap flips the sign of that task's difference d(t). The p-value is the share of swap
 * patterns whose |mean(d)| is at least the observed |mean(d)|.
 *
 * Exact: all 2^n patterns when n <= 20, where n counts the tasks with a non-zero difference (the observed data is the pattern with no flips, so it is always counted and
 * p >= 1/2^(n-1) because the all-flipped pattern is its mirror image).
 * Random: `resamples` random patterns, p = (count + 1) / (patterns + 1), the usual add-one estimate that is never 0.
 *
 * Hand-computed check, 4 tasks with differences d = [3, 1, -1, 2] (mean 1.25, sum 5): flipping the signs of a subset of
 * tasks gives sum = 7 - 2N, where 7 = sum of |d| and N = the sum of |d| over the tasks that end up negative. |sum| >= 5
 * needs N <= 1 or N >= 6. Over the 16 subsets of {3, 1, 1, 2}: N = 0 (1 subset), N = 1 (2 subsets, either "1"), N = 6
 * (2 subsets: {1,2,3} with either "1"), N = 7 (1 subset, all). That is 3 + 3 = 6 of 16, so p = 6 / 16 = 0.375.
 * (Another: d = [1, 1, 1, 1] has |sum| = 4 only for the two same-sign patterns: p = 2/16 = 0.125.)
 */
export function permutationTest(all: readonly number[], seed: number, resamples = DEFAULT_RESAMPLES): PermutationResult {
  // A task with difference 0 contributes 0 to the sum whatever its sign, so the p-value over all tasks equals the
  // p-value over the differing tasks. Dropping the zeros keeps the test exact up to 20 DIFFERING tasks.
  const d = all.filter((x) => x !== 0);
  const n = d.length;
  const observed = Math.abs(d.reduce((a, b) => a + b, 0));
  const eps = 1e-12 * Math.max(1, observed);
  if (n <= EXACT_MAX_TASKS) {
    const total = 2 ** n;
    let count = 0;
    for (let mask = 0; mask < total; mask++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += ((mask >> i) & 1) === 1 ? -(d[i] as number) : (d[i] as number);
      if (Math.abs(s) >= observed - eps) count++;
    }
    return { pValue: count / total, method: 'exact', patterns: total };
  }
  const rng = mulberry32(seed);
  let count = 0;
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += rng() < 0.5 ? -(d[i] as number) : (d[i] as number);
    if (Math.abs(s) >= observed - eps) count++;
  }
  return { pValue: (count + 1) / (resamples + 1), method: 'monte_carlo', patterns: resamples };
}

/** Holm-Bonferroni step-down adjustment. Returns adjusted p-values in the input order. NaN stays NaN. */
export function holmAdjust(p: readonly number[]): number[] {
  const order = p
    .map((v, i) => ({ v, i }))
    .filter((x) => !Number.isNaN(x.v))
    .sort((a, b) => a.v - b.v);
  const m = order.length;
  const adj = p.map(() => NaN);
  let running = 0;
  order.forEach((x, rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * x.v));
    adj[x.i] = running;
  });
  return adj;
}

export type Verdict = 'better' | 'worse' | 'no_detectable_difference' | 'inconclusive' | 'not_enough_data';

/**
 * The verdict rule, for the primary metric only. `better` or `worse` ONLY when the Holm-adjusted p-value is below 0.05 AND the
 * t-interval excludes zero. The two can disagree (the interval uses the mean and spread of the differences, the exact test only
 * their signs and sizes), and then the word is `inconclusive`: for example 4 of 24 tasks going from 0 to 1 gives an interval just
 * above zero while the smallest reachable p-value is far above 0.05. `not_enough_data` when there are fewer than MIN_PAIRED_TASKS
 * paired tasks, or fewer than MIN_DIFFERING_TASKS of them differ at all and the interval includes zero. Otherwise
 * `no_detectable_difference`.
 */
export function decideVerdict(
  c: { pairedTasks: number; effect: number | null; lo: number | null; hi: number | null; nonZeroTasks: number },
  pAdjusted: number | null,
  higherIsBetter = true,
): Verdict {
  if (c.pairedTasks < MIN_PAIRED_TASKS || c.effect === null || c.lo === null || c.hi === null || pAdjusted === null)
    return 'not_enough_data';
  const excludesZero = c.lo > 0 || c.hi < 0;
  // With fewer than MIN_DIFFERING_TASKS differing tasks no p-value below 0.05 is reachable. If the interval nevertheless excludes
  // zero the two disagree (inconclusive); if it does not, there is simply nothing to decide on.
  if (c.nonZeroTasks < MIN_DIFFERING_TASKS) return excludesZero ? 'inconclusive' : 'not_enough_data';
  const rejects = pAdjusted < ALPHA;
  if (excludesZero && rejects) return c.effect > 0 === higherIsBetter ? 'better' : 'worse';
  return excludesZero !== rejects ? 'inconclusive' : 'no_detectable_difference';
}

/** The smallest two-sided p-value the exact sign-flip test can reach when `k` paired tasks have a non-zero difference: 2 / 2^k. */
export const minAchievableP = (k: number): number => (k <= 0 ? 1 : Math.min(1, 2 ** (1 - k)));

/**
 * The size of a UNIFORM true improvement (the same on every task) that the verdict rule would detect in 80% of repeats of this
 * experiment, by simulation: resample the observed per-task differences with replacement, remove their mean, add the shift, and
 * apply the rule (paired t-interval excludes zero, and a sign-flip p-value below 0.05; a single comparison, no Holm). The shift is
 * found by bisection on [0, 1]. The same random numbers are used for every shift, so the result is deterministic for a seed.
 * Returns null when it cannot be estimated: fewer than MIN_PAIRED_TASKS tasks, fewer than MIN_DIFFERING_TASKS differing tasks,
 * no variation between the differences, or no shift up to 1 (100 points) reaches 80%.
 * Caveats: tasks already at the ceiling cannot improve, so for ceiling-heavy sets the figure is optimistic; the p-value inside
 * the simulation is a Monte Carlo estimate with `flips` random sign patterns, also for 20 tasks or fewer.
 */
export function detectableShift(d: readonly number[], seed: number, opts: { sims?: number; flips?: number } = {}): number | null {
  const n = d.length;
  const sims = opts.sims ?? 300;
  const flips = opts.flips ?? 500;
  if (n < MIN_PAIRED_TASKS || d.filter((x) => Math.abs(x) > 1e-12).length < MIN_DIFFERING_TASKS) return null;
  const m = mean(d);
  const centered = d.map((x) => x - m);
  if (sampleSd(centered) < 1e-12) return null;
  const tq = t975(n - 1);
  const power = (delta: number): number => {
    const rng = mulberry32(seed);
    let hits = 0;
    const sample = new Array<number>(n);
    for (let s = 0; s < sims; s++) {
      for (let i = 0; i < n; i++) sample[i] = (centered[Math.floor(rng() * n)] as number) + delta;
      const mu = mean(sample);
      const se = sampleSd(sample) / Math.sqrt(n);
      if (mu - tq * se <= 0) continue; // the interval must exclude zero, on the positive side
      let sum = 0;
      for (let i = 0; i < n; i++) sum += sample[i] as number;
      const obs = Math.abs(sum);
      let count = 0;
      for (let f = 0; f < flips; f++) {
        let t = 0;
        for (let i = 0; i < n; i++) t += rng() < 0.5 ? -(sample[i] as number) : (sample[i] as number);
        if (Math.abs(t) >= obs - 1e-12) count++;
      }
      if ((count + 1) / (flips + 1) < ALPHA) hits++;
    }
    return hits / sims;
  };
  if (power(1) < 0.8) return null;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (power(mid) >= 0.8) hi = mid;
    else lo = mid;
  }
  return hi;
}

export interface Comparison {
  pairedTasks: number;
  tasksOnlyInBaseline: number;
  tasksOnlyInOther: number;
  /** mean over paired tasks of d(t) = m(t, other) - m(t, baseline). */
  effect: number | null;
  /** Paired t-interval; null with fewer than 2 paired tasks. */
  lo: number | null;
  hi: number | null;
  se: number | null;
  pValue: number | null;
  pMethod: PermutationResult['method'] | null;
  /** Paired tasks whose difference is not zero: only these can move the exact test. */
  nonZeroTasks: number;
  /** The smallest p-value the exact test can give with `nonZeroTasks` differing tasks: 2 / 2^k. */
  minAchievableP: number;
  /** Uniform shift detected in 80% of simulated repeats under the verdict rule; see detectableShift. Null unless requested and estimable. */
  detectableShift: number | null;
  /** True when the standard error is zero (all per-task differences are equal): precision cannot be estimated. */
  noVariation: boolean;
  perTask: Array<{ taskId: string; baseline: number | null; other: number | null; difference: number | null }>;
}

/**
 * Compares `other` against `baseline` on the tasks present in both (mean metrics). A task counts only if both
 * configurations have at least one usable trial for it; the others are dropped from the pairing and counted.
 */
export function compare(
  baseline: ReadonlyMap<string, Cell>,
  other: ReadonlyMap<string, Cell>,
  opts: {
    seed: number;
    /** Valid range of a difference of two values of the metric (for proportions [-1, 1]); the effect interval is clipped to it. */ diffRange?: readonly [
      number,
      number,
    ];
    resamples?: number;
    detectable?: boolean;
  },
): Comparison {
  const pairs: Pair[] = [];
  let onlyBaseline = 0;
  let onlyOther = 0;
  for (const [taskId, a] of [...baseline].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const b = other.get(taskId);
    if (a.length > 0 && b && b.length > 0) pairs.push({ taskId, baseline: a, other: b });
    else if (a.length > 0) onlyBaseline++;
  }
  for (const [taskId, b] of other) if (b.length > 0 && !(baseline.get(taskId)?.length ?? 0)) onlyOther++;

  const perTask = pairs.map((p) => {
    const a = cellMean(p.baseline);
    const b = cellMean(p.other);
    return { taskId: p.taskId, baseline: a, other: b, difference: b - a };
  });
  const base = { pairedTasks: pairs.length, tasksOnlyInBaseline: onlyBaseline, tasksOnlyInOther: onlyOther, perTask };
  const d = perTask.map((t) => t.difference);
  const n = d.length;
  const nonZeroTasks = d.filter((x) => Math.abs(x) > 1e-12).length;
  const common = { nonZeroTasks, minAchievableP: minAchievableP(nonZeroTasks), detectableShift: null };
  if (n === 0) return { ...base, ...common, effect: null, lo: null, hi: null, se: null, pValue: null, pMethod: null, noVariation: false };
  const effect = mean(d);
  // Below MIN_PAIRED_TASKS tasks only the effect is reported: no interval and no p-value are shown for so few tasks.
  if (n < MIN_PAIRED_TASKS)
    return { ...base, ...common, effect, lo: null, hi: null, se: null, pValue: null, pMethod: null, noVariation: false };

  const sd = sampleSd(d);
  const se = sd / Math.sqrt(n);
  const half = t975(n - 1) * se;
  const perm = permutationTest(d, opts.seed, opts.resamples ?? DEFAULT_RESAMPLES);
  // Rounding noise in the differences must not look like "variation".
  const noVariation = se < 1e-12;
  const clipTo = (v: number) => (opts.diffRange ? Math.min(opts.diffRange[1], Math.max(opts.diffRange[0], v)) : v);
  return {
    ...base,
    ...common,
    detectableShift: opts.detectable ? detectableShift(d, opts.seed ^ 0x5bd1e995) : null,
    effect,
    lo: clipTo(effect - half),
    hi: clipTo(effect + half),
    se,
    pValue: perm.pValue,
    pMethod: perm.method,
    noVariation,
  };
}
