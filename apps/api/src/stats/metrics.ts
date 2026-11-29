import type { Trial } from '../db/entities';
import type { Kind, Obs } from './stats';

export interface MetricDef {
  key: string;
  label: string;
  /** Primary metric (pass rate) is reported first; the rest are secondary (PLAN section 7). */
  primary: boolean;
  higherIsBetter: boolean;
  kind: Kind;
  /** Valid range of the per-task mean, used to clip intervals (a pass rate is within 0 and 1). */
  range: readonly [number, number | null];
  unit: 'fraction' | 'score' | 'usd' | 'ms' | 'count' | 'usd_per_success';
  /** The trial's (numerator, denominator), or null when the trial has no value for this metric (excluded and counted). */
  obs(t: Trial): Obs | null;
}

const nn = (v: number | null): number | null => (v === null || v === undefined ? null : v);

/** Only `scored` trials are ever passed in. Infrastructure errors, cancelled and unfinished trials never get here. */
export const METRICS: MetricDef[] = [
  {
    key: 'pass_rate',
    range: [0, 1],
    label: 'Pass rate',
    primary: true,
    higherIsBetter: true,
    kind: 'mean',
    unit: 'fraction',
    obs: (t) => (t.passed === null ? null : [t.passed ? 1 : 0, 1]),
  },
  {
    key: 'score',
    range: [0, 1],
    label: 'Mean score',
    primary: false,
    higherIsBetter: true,
    kind: 'mean',
    unit: 'score',
    obs: (t) => (nn(t.score) === null ? null : [t.score as number, 1]),
  },
  {
    key: 'cost_usd',
    range: [0, null],
    label: 'Cost per trial',
    primary: false,
    higherIsBetter: false,
    kind: 'mean',
    unit: 'usd',
    obs: (t) => (nn(t.costUsd) === null ? null : [t.costUsd as number, 1]),
  },
  {
    key: 'duration_ms',
    range: [0, null],
    label: 'Duration per trial',
    primary: false,
    higherIsBetter: false,
    kind: 'mean',
    unit: 'ms',
    obs: (t) => (nn(t.durationMs) === null ? null : [t.durationMs as number, 1]),
  },
  {
    key: 'tokens',
    range: [0, null],
    label: 'Tokens per trial (prompt incl. cache + output)',
    primary: false,
    higherIsBetter: false,
    kind: 'mean',
    unit: 'count',
    obs: (t) => (nn(t.tokensIn) === null ? null : [(t.tokensIn ?? 0) + (t.tokensOut ?? 0), 1]),
  },
  {
    key: 'tool_calls',
    range: [0, null],
    label: 'Tool calls per trial',
    primary: false,
    higherIsBetter: false,
    kind: 'mean',
    unit: 'count',
    obs: (t) => (nn(t.toolCallCount) === null ? null : [t.toolCallCount as number, 1]),
  },
  {
    key: 'cost_per_success',
    range: [0, null],
    label: 'Cost per successful trial',
    primary: false,
    higherIsBetter: false,
    kind: 'ratio',
    unit: 'usd_per_success',
    obs: (t) => (nn(t.costUsd) === null || t.passed === null ? null : [t.costUsd as number, t.passed ? 1 : 0]),
  },
];

export const metricByKey = (key: string): MetricDef | undefined => METRICS.find((m) => m.key === key);
