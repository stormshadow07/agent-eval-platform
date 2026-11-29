import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TRIAL_STATUSES } from '@evals/shared';
import type {
  ComparisonConfigSummary,
  ComparisonResponse,
  MetricComparisonRow,
  MetricResult,
  SensitivityResult,
  TaskTableRow,
  TrialStatus,
  Verdict,
} from '@evals/shared';
import { seedFrom } from '../common/prng';
import { AppError, notFound } from '../common/errors';
import { AgentConfig, Experiment, Task, Trial } from '../db/entities';
import { MetricDef, METRICS, metricByKey } from './metrics';
import {
  Cell,
  DEFAULT_RESAMPLES,
  MIN_DIFFERING_TASKS,
  MIN_PAIRED_TASKS,
  compare,
  decideVerdict,
  holmAdjust,
  pooledRatio,
  summarize,
} from './stats';

/** Scored trials only. Everything else is counted by the caller and never analysed. */
export function buildCells(
  trials: readonly Trial[],
  metric: MetricDef,
  /** Sensitivity analysis: count infrastructure-error trials as failed trials (pass rate only). */
  infraAsFailure = false,
): { cells: Map<string, Cell>; used: number; noValue: number } {
  const cells = new Map<string, Cell[number][]>();
  let used = 0;
  let noValue = 0;
  for (const t of trials) {
    let o = null as ReturnType<MetricDef['obs']>;
    if (t.status === 'scored') {
      o = metric.obs(t);
      if (!o) {
        noValue++;
        continue;
      }
    } else if (infraAsFailure && t.status === 'infra_error') o = [0, 1];
    else continue;
    used++;
    (cells.get(t.taskId) ?? cells.set(t.taskId, []).get(t.taskId))?.push(o);
  }
  return { cells, used, noValue };
}

/** Valid range of a difference of two values of the metric: a difference of proportions lies in [-1, 1]; unbounded otherwise. */
const diffRange = (m: MetricDef): [number, number] | undefined =>
  m.range[1] === null ? undefined : [-(m.range[1] - m.range[0]), m.range[1] - m.range[0]];

const sign = (v: number) => (v >= 0 ? '+' : '-');
/** Formats a value in the metric's unit. `suffix: false` leaves the unit word off (for the first bound of a range). */
function fmt(unit: MetricResult['unit'], v: number, signed: boolean, suffix = true): string {
  const a = Math.abs(v);
  const s = signed ? sign(v) : v < 0 ? '-' : '';
  switch (unit) {
    case 'fraction':
    case 'score':
      return `${s}${(a * 100).toFixed(1)}${suffix ? ' points' : ''}`;
    case 'usd':
    case 'usd_per_success':
      return `${s}$${a.toFixed(4)}`;
    case 'ms':
      return `${s}${(a / 1000).toFixed(1)}${suffix ? ' s' : ''}`;
    default:
      return `${s}${a.toFixed(1)}`;
  }
}
const fmtP = (p: number | null) => (p === null ? 'n/a' : p < 0.001 ? '< 0.001' : p.toFixed(3));

interface Raw {
  pairedTasks: number;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  pValue: number | null;
  pAdjusted: number | null;
  noVariation: boolean;
  nonZeroTasks: number;
  minAchievableP: number;
  detectableShift: number | null;
}

function precision(metric: MetricDef, row: Raw): string {
  if (row.noVariation) return 'No variation was observed between tasks, so precision cannot be estimated.';
  if (row.detectableShift === null) return 'A detectable-effect figure could not be estimated.';
  return (
    `If every task really improved by the same amount, the verdict rule would detect a difference of about ${fmt(metric.unit, row.detectableShift, false)} ` +
    'in 80% of simulated repeats of this experiment (simulated from the observed per-task differences; optimistic for tasks already at the ceiling).'
  );
}

/** The one-sentence summary. Only the primary metric of an unfiltered response gets a verdict word. */
function sentence(
  metric: MetricDef,
  baselineName: string,
  name: string,
  row: Raw,
  verdict: Verdict | null,
  repeats: number,
  several: boolean,
): string {
  const u = metric.unit;
  const label = metric.label.toLowerCase();
  if (row.pairedTasks < MIN_PAIRED_TASKS || row.effect === null)
    return `Not enough data to compare ${name} with ${baselineName} on ${label}: ${row.pairedTasks} paired task(s), at least ${MIN_PAIRED_TASKS} are needed.`;
  const eff = fmt(u, row.effect, true);
  const data = `${row.pairedTasks} tasks x ${repeats} repeats`;
  if (verdict === null) {
    const interval =
      row.lo === null || row.hi === null
        ? 'no interval'
        : row.noVariation
          ? 'no variation between tasks, so no interval'
          : `95% CI ${fmt(u, row.lo, true, false)} to ${fmt(u, row.hi, true)}`;
    return `Exploratory, no verdict: ${name} against ${baselineName} on ${label}: ${eff} (${interval}), ${data}.`;
  }
  const interval =
    row.lo === null || row.hi === null
      ? 'no interval'
      : row.noVariation
        ? 'no variation between tasks, so no interval'
        : `95% CI ${fmt(u, row.lo, true, false)} to ${fmt(u, row.hi, true)}`;
  const eq = (v: number | null): string => (fmtP(v).startsWith('<') ? ` ${fmtP(v)}` : ` = ${fmtP(v)}`);
  const p = `p${eq(row.pValue)}${several && row.pAdjusted !== null ? `, Holm-adjusted p${eq(row.pAdjusted)}` : ''}`;
  if (row.nonZeroTasks < MIN_DIFFERING_TASKS) {
    const reach = `With ${row.nonZeroTasks} differing task(s) the smallest p-value the exact test can give is 2/2^${row.nonZeroTasks} = ${fmtP(row.minAchievableP)}; a verdict needs at least ${MIN_DIFFERING_TASKS} differing tasks.`;
    return verdict === 'inconclusive'
      ? `Inconclusive: for ${name} against ${baselineName} on ${label} the 95% t-interval (${fmt(u, row.lo as number, true, false)} to ${fmt(u, row.hi as number, true)}) excludes zero, but only ${row.nonZeroTasks} of ${row.pairedTasks} paired tasks differ, so the exact permutation test cannot reject. ${reach} Effect ${eff}, ${data}.`
      : `Only ${row.nonZeroTasks} of ${row.pairedTasks} paired tasks differ between ${name} and ${baselineName} on ${label} (effect ${eff}, ${data}), so no verdict is possible with this sample. ${reach}`;
  }
  if (verdict === 'inconclusive') {
    const excludes = row.lo !== null && row.hi !== null && (row.lo > 0 || row.hi < 0);
    return excludes
      ? `Inconclusive: for ${name} against ${baselineName} on ${label} the 95% t-interval (${fmt(u, row.lo as number, true, false)} to ${fmt(u, row.hi as number, true)}) excludes zero, but the exact permutation test does not reject (${p}), so the rule gives no verdict. Effect ${eff}, ${data}; ${row.nonZeroTasks} tasks differ.`
      : `Inconclusive: for ${name} against ${baselineName} on ${label} the exact permutation test rejects (${p}), but the 95% t-interval (${fmt(u, row.lo as number, true, false)} to ${fmt(u, row.hi as number, true)}) includes zero, so the rule gives no verdict. Effect ${eff}, ${data}.`;
  }
  if (verdict === 'no_detectable_difference')
    return `No detectable difference between ${name} and ${baselineName} on ${label}: ${eff} (${interval}, ${p}), ${data}. ${precision(metric, row)}`;
  return `${name} is ${verdict} than ${baselineName} on ${label}: ${eff} (${interval}, ${p}), ${data}.`;
}

@Injectable()
export class ComparisonService {
  constructor(private readonly ds: DataSource) {}

  async comparison(
    experimentId: string,
    q: { baseline?: string; metric?: string; category?: string; categories?: '0' | '1' },
    resamples = DEFAULT_RESAMPLES,
  ): Promise<ComparisonResponse> {
    const exp = await this.ds.getRepository(Experiment).findOneBy({ id: experimentId });
    if (!exp) throw notFound('Experiment', experimentId);
    const allIds = [exp.baselineConfigId, ...exp.configIds];
    const baselineId = q.baseline ?? exp.baselineConfigId;
    if (!allIds.includes(baselineId))
      throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', `baseline ${baselineId} is not a configuration of this experiment`);
    const metrics = q.metric ? [metricByKey(q.metric)] : METRICS;
    if (metrics.includes(undefined))
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        `Unknown metric "${q.metric}". Known: ${METRICS.map((m) => m.key).join(', ')}`,
      );

    const configs = new Map((await this.ds.getRepository(AgentConfig).findBy(allIds.map((id) => ({ id })))).map((c) => [c.id, c]));
    const tasks = await this.ds.getRepository(Task).find({ where: { taskSetId: exp.taskSetId }, order: { key: 'ASC' } });
    let trials = await this.ds.getRepository(Trial).findBy({ experimentId });
    const allCategories = [...new Set(tasks.map((t) => t.category))].sort();
    if (q.category) {
      if (!allCategories.includes(q.category))
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_FAILED',
          `Unknown category "${q.category}". Known: ${allCategories.join(', ')}`,
        );
      const ids = new Set(tasks.filter((t) => t.category === q.category).map((t) => t.id));
      trials = trials.filter((t) => ids.has(t.taskId));
      tasks.splice(0, tasks.length, ...tasks.filter((t) => ids.has(t.id)));
    }
    const byConfig = new Map<string, Trial[]>(allIds.map((id) => [id, []]));
    for (const t of trials) byConfig.get(t.configId)?.push(t);
    const otherIds = allIds.filter((id) => id !== baselineId);
    const name = (id: string) => (configs.get(id) as AgentConfig).name;
    const taskKey = new Map(tasks.map((t) => [t.id, t.key]));
    const filtered = Boolean(q.category);

    /** Runs the statistics for the given metrics over the given trials. `exploratoryAll`: no verdicts at all (a subset). */
    const analyse = (metricList: MetricDef[], byConf: Map<string, Trial[]>, exploratoryAll: boolean): MetricResult[] => {
      const counts = (id: string): Record<TrialStatus, number> => {
        const c = Object.fromEntries(TRIAL_STATUSES.map((s) => [s, 0])) as Record<TrialStatus, number>;
        for (const t of byConf.get(id) ?? []) c[t.status]++;
        return c;
      };
      return metricList.map((metric) => {
        const exploratory = exploratoryAll || !metric.primary;
        const plainFigureOnly = metric.kind === 'ratio';
        const built = new Map(allIds.map((id) => [id, buildCells(byConf.get(id) ?? [], metric)]));
        const get = (id: string) => built.get(id) as ReturnType<typeof buildCells>;

        const summaries: ComparisonConfigSummary[] = allIds.map((id) => {
          const b = get(id);
          const cs = [...b.cells.values()];
          const tc = counts(id);
          const finished = tc.scored + tc.infra_error;
          let estimate: number | null = null;
          let lo: number | null = null;
          let hi: number | null = null;
          if (plainFigureOnly) {
            const r = pooledRatio(cs);
            estimate = Number.isNaN(r) ? null : r;
          } else if (cs.length) {
            const s = summarize(cs, metric.range);
            estimate = s.estimate;
            lo = s.lo;
            hi = s.hi;
          }
          return {
            configId: id,
            name: name(id),
            usedTrials: b.used,
            tasks: cs.length,
            estimate,
            lo,
            hi,
            trialCounts: tc,
            excludedTrials: (byConf.get(id)?.length ?? 0) - b.used,
            infraErrors: tc.infra_error,
            infraShare: finished ? tc.infra_error / finished : 0,
          };
        });

        if (plainFigureOnly)
          return {
            key: metric.key,
            label: metric.label,
            primary: metric.primary,
            exploratory: true,
            higherIsBetter: metric.higherIsBetter,
            unit: metric.unit,
            plainFigureOnly,
            configs: summaries,
            comparisons: [],
          };

        const raw = otherIds.map((id) => ({
          id,
          c: compare(get(baselineId).cells, get(id).cells, {
            seed: seedFrom(exp.seed, 'paired', metric.key, baselineId, id),
            diffRange: diffRange(metric),
            resamples,
            detectable: !exploratory,
          }),
        }));
        const adjusted = holmAdjust(raw.map((r) => r.c.pValue ?? NaN));
        const adj = (i: number) => (Number.isNaN(adjusted[i] as number) ? null : (adjusted[i] as number));
        const several = raw.length > 1;

        // Sensitivity (primary metric): every infrastructure-error trial counted as a failed trial.
        let sens: Map<string, SensitivityResult> | null = null;
        if (!exploratory) {
          const sb = new Map(allIds.map((id) => [id, buildCells(byConf.get(id) ?? [], metric, true).cells]));
          const sraw = otherIds.map((id) => ({
            id,
            c: compare(sb.get(baselineId) as Map<string, Cell>, sb.get(id) as Map<string, Cell>, {
              seed: seedFrom(exp.seed, 'sens', metric.key, id),
              diffRange: diffRange(metric),
              resamples,
            }),
          }));
          const sadj = holmAdjust(sraw.map((r) => r.c.pValue ?? NaN));
          sens = new Map(
            sraw.map((r, i) => {
              const pa = Number.isNaN(sadj[i] as number) ? null : (sadj[i] as number);
              return [
                r.id,
                { verdict: decideVerdict(r.c, pa, metric.higherIsBetter), effect: r.c.effect, lo: r.c.lo, hi: r.c.hi, pAdjusted: pa },
              ];
            }),
          );
        }

        const comparisons: MetricComparisonRow[] = raw.map(({ id, c }, i) => {
          const verdict = exploratory ? null : decideVerdict(c, adj(i), metric.higherIsBetter);
          const a = summaries.find((s) => s.configId === baselineId) as ComparisonConfigSummary;
          const b = summaries.find((s) => s.configId === id) as ComparisonConfigSummary;
          let warning: string | null = null;
          if (!exploratory && (Math.abs(a.infraShare - b.infraShare) > 0.05 || a.infraShare > 0.1 || b.infraShare > 0.1))
            warning = `Warning: infrastructure errors were excluded at different rates (${a.name} ${(a.infraShare * 100).toFixed(1)}%, ${b.name} ${(b.infraShare * 100).toFixed(1)}% of finished trials). If every excluded trial had been a failure the verdict would be "${sens?.get(id)?.verdict ?? 'n/a'}".`;
          const r: Raw = {
            pairedTasks: c.pairedTasks,
            effect: c.effect,
            lo: c.lo,
            hi: c.hi,
            pValue: c.pValue,
            pAdjusted: adj(i),
            noVariation: c.noVariation,
            nonZeroTasks: c.nonZeroTasks,
            minAchievableP: c.minAchievableP,
            detectableShift: c.detectableShift,
          };
          const text = sentence(metric, name(baselineId), name(id), r, verdict, exp.repeats, several);
          return {
            configId: id,
            name: name(id),
            pairedTasks: c.pairedTasks,
            tasksOnlyInBaseline: c.tasksOnlyInBaseline,
            tasksOnlyInOther: c.tasksOnlyInOther,
            effect: c.effect,
            lo: c.lo,
            hi: c.hi,
            pValue: c.pValue,
            pAdjusted: adj(i),
            pMethod: c.pMethod,
            verdict,
            nonZeroTasks: c.nonZeroTasks,
            minAchievableP: c.minAchievableP,
            detectableShift: c.detectableShift,
            noVariation: c.noVariation,
            summary: warning ? `${text} ${warning}` : text,
            sensitivity: sens?.get(id) ?? null,
            warning,
            perTask: c.perTask.map((p) => ({
              taskId: p.taskId,
              key: taskKey.get(p.taskId) ?? p.taskId,
              baseline: p.baseline,
              other: p.other,
              difference: p.difference,
            })),
          };
        });
        return {
          key: metric.key,
          label: metric.label,
          primary: metric.primary,
          exploratory,
          higherIsBetter: metric.higherIsBetter,
          unit: metric.unit,
          plainFigureOnly,
          configs: summaries,
          comparisons,
        };
      });
    };

    const results = analyse(metrics as MetricDef[], byConfig, filtered);
    // Per category (pass rate only), always exploratory: the headline result must be readable per kind of task.
    const categories: ComparisonResponse['categories'] =
      filtered || q.categories === '0'
        ? []
        : allCategories.map((category) => {
            const ids = new Set(tasks.filter((t) => t.category === category).map((t) => t.id));
            const sub = new Map([...byConfig].map(([id, ts]) => [id, ts.filter((t) => ids.has(t.taskId))]));
            return { category, tasks: ids.size, metric: analyse([metricByKey('pass_rate') as MetricDef], sub, true)[0] as MetricResult };
          });

    const taskRows: TaskTableRow[] = tasks.map((task) => {
      const row: TaskTableRow = { taskId: task.id, key: task.key, category: task.category, configs: {}, versusBaseline: {} };
      for (const id of allIds) {
        const ts = (byConfig.get(id) ?? []).filter((t) => t.taskId === task.id);
        const scored = ts.filter((t) => t.status === 'scored' && t.passed !== null);
        const passes = scored.filter((t) => t.passed).length;
        const frac = scored.length ? passes / scored.length : null;
        row.configs[id] = {
          scored: scored.length,
          passes,
          passFraction: frac,
          flaky: frac !== null && frac > 0 && frac < 1,
          infraErrors: ts.filter((t) => t.status === 'infra_error').length,
        };
      }
      const base = row.configs[baselineId]?.passFraction ?? null;
      for (const id of otherIds) {
        const f = row.configs[id]?.passFraction ?? null;
        const delta = base === null || f === null ? null : f - base;
        row.versusBaseline[id] = {
          delta,
          status: delta === null ? 'unknown' : delta > 1e-9 ? 'improved' : delta < -1e-9 ? 'regressed' : 'same',
        };
      }
      return row;
    });

    const unfinished = trials.filter((t) => t.status === 'pending' || t.status === 'running').length;
    return {
      experimentId,
      experimentStatus: exp.status,
      adapter: exp.adapter,
      baselineConfigId: baselineId,
      seed: exp.seed,
      resamples,
      repeats: exp.repeats,
      complete: unfinished === 0 && exp.status !== 'draft',
      exploratory: filtered,
      category: q.category ?? null,
      availableCategories: allCategories,
      metrics: results,
      categories,
      tasks: taskRows,
    };
  }
}
