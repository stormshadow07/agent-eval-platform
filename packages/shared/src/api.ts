import type { AdapterName, ExperimentStatus, TrialStatus } from './constants';

/** Consistent error body returned by every failing API call. */
export interface ApiErrorBody {
  statusCode: number;
  error: { code: string; message: string; details?: unknown };
}

export interface HealthResponse {
  status: 'ok';
  /** Default adapter for new experiments. `mock` means no model is called. */
  adapter: AdapterName;
  hermes: { available: boolean; version: string | null; error?: string };
  /** True only when the API key for every provider that stored configurations use (default anthropic) is set. */
  providerKeySet: boolean;
  providerKeys: Record<string, boolean>;
  database: 'ok';
  time: string;
}

export type TrialCounts = Record<TrialStatus, number> & { total: number; passed: number };

export interface ProgressSnapshot {
  experimentId: string;
  status: ExperimentStatus;
  counts: TrialCounts;
}

export interface TrialUpdate {
  experimentId: string;
  trialId: string;
  taskId: string;
  configId: string;
  repeatIndex: number;
  status: TrialStatus;
  attempt: number;
}

// ---- GET /api/experiments/:id/comparison (PLAN sections 7 and 8) ----
/**
 * `inconclusive`: the interval and the exact test disagree. `not_enough_data`: fewer than 8 paired tasks, or fewer than 6 of them
 * differ at all (then no p-value below 0.05 can be reached).
 */
export type Verdict = 'better' | 'worse' | 'no_detectable_difference' | 'inconclusive' | 'not_enough_data';
export type MetricUnit = 'fraction' | 'score' | 'usd' | 'ms' | 'count' | 'usd_per_success';

export interface ComparisonConfigSummary {
  configId: string;
  name: string;
  /** Trials that entered this metric (scored, with a value). */
  usedTrials: number;
  tasks: number;
  /** Mean over tasks of the per-task mean (a plain pooled figure for ratio metrics). */
  estimate: number | null;
  /** 95% t-interval over tasks, clipped to the metric's range; null for ratio metrics and with fewer than 2 tasks. */
  lo: number | null;
  hi: number | null;
  /** Trials of this configuration by status, always visible. Only `scored` trials are analysed. */
  trialCounts: Record<TrialStatus, number>;
  /** Trials left out of this metric: not scored (infra errors, cancelled, unfinished) or scored without a value. */
  excludedTrials: number;
  infraErrors: number;
  /** infra_error / (scored + infra_error): the share of finished trials excluded as infrastructure errors. */
  infraShare: number;
}

export interface SensitivityResult {
  /** The pass-rate comparison recomputed with every infrastructure-error trial counted as a failed trial. */
  verdict: Verdict;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  pAdjusted: number | null;
}

export interface MetricComparisonRow {
  configId: string;
  name: string;
  pairedTasks: number;
  tasksOnlyInBaseline: number;
  tasksOnlyInOther: number;
  effect: number | null;
  /** Paired t-interval for the mean of the per-task differences. */
  lo: number | null;
  hi: number | null;
  pValue: number | null;
  /** Holm-adjusted across the comparisons against the baseline of this metric; equal to pValue with a single comparison. */
  pAdjusted: number | null;
  pMethod: 'exact' | 'monte_carlo' | null;
  /** Only the primary metric of an unfiltered response gets a verdict; exploratory results have `null`. */
  verdict: Verdict | null;
  /** Paired tasks whose difference is not zero, and the smallest p-value the exact test can give with them (2 / 2^k). */
  nonZeroTasks: number;
  minAchievableP: number;
  /** Primary metric only: a uniform true improvement the verdict rule would detect in 80% of simulated repeats; null when not estimable. */
  detectableShift: number | null;
  /** All per-task differences are equal: the standard error is zero and precision cannot be estimated. */
  noVariation: boolean;
  /** One plain sentence for the page header. */
  summary: string;
  /** Primary metric only: the verdict if every infrastructure-error trial had been a failure. */
  sensitivity: SensitivityResult | null;
  /** Set when exclusion rates differ between the arms by more than 5 points or an arm exceeds 10%. */
  warning: string | null;
  perTask: Array<{ taskId: string; key: string; baseline: number | null; other: number | null; difference: number | null }>;
}

export interface MetricResult {
  key: string;
  label: string;
  primary: boolean;
  /** Exploratory results show effect, interval and task counts but no verdict word and no claim. */
  exploratory: boolean;
  higherIsBetter: boolean;
  unit: MetricUnit;
  /** Ratio metrics (cost per successful trial) are a plain figure per configuration: no interval, no comparison. */
  plainFigureOnly: boolean;
  configs: ComparisonConfigSummary[];
  comparisons: MetricComparisonRow[];
}

export interface TaskTableRow {
  taskId: string;
  key: string;
  category: string;
  /** Per configuration: pass fraction over scored trials, and whether the task is flaky (fraction strictly between 0 and 1). */
  configs: Record<string, { scored: number; passes: number; passFraction: number | null; flaky: boolean; infraErrors: number }>;
  /** Against the baseline, by pass fraction. Not a test of that single task: with few repeats it is a hint only. */
  versusBaseline: Record<string, { delta: number | null; status: 'improved' | 'regressed' | 'same' | 'unknown' }>;
}

export interface ComparisonResponse {
  experimentId: string;
  experimentStatus: ExperimentStatus;
  adapter: AdapterName;
  baselineConfigId: string;
  seed: number;
  resamples: number;
  repeats: number;
  /** False while trials are still pending or running: the numbers describe the data so far. */
  complete: boolean;
  /** True when filtered to one category: every result is then exploratory. */
  exploratory: boolean;
  /** Set when the response was filtered to one task category. */
  category: string | null;
  availableCategories: string[];
  metrics: MetricResult[];
  /** Pass rate per task category (exploratory; empty when filtered to one category). */
  categories: Array<{ category: string; tasks: number; metric: MetricResult }>;
  tasks: TaskTableRow[];
}
