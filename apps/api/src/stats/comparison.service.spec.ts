import { Experiment, Trial } from '../db/entities';
import { Harness, makeHarness, seedConfig, seedTaskSet, waitFor } from '../testing/harness.test-util';
import { ComparisonService, buildCells } from './comparison.service';
import { metricByKey } from './metrics';

/** 8 skill tasks and 4 reasoning controls on the mock adapter: skills help the first group, not the second. */
async function finished(h: Harness, repeats = 4) {
  const defs = [
    ...Array.from({ length: 8 }, (_, i) => ({ key: `skill-${i}`, category: 'skill' })),
    ...Array.from({ length: 4 }, (_, i) => ({ key: `ctrl-${i}`, category: 'reasoning' })),
  ];
  const { set } = await seedTaskSet(
    h.ds,
    defs.map((d) => ({ ...d, prompts: [`do ${d.key}`] })),
  );
  const a = await seedConfig(h.ds, 'baseline');
  const b = await seedConfig(h.ds, 'with skills', { toolsets: ['terminal', 'file', 'skills'], skills: ['catalog-rules'] });
  const exp = await h.experiments.create({
    name: 'e',
    taskSetId: set.id,
    baselineConfigId: a.id,
    configIds: [b.id],
    repeats,
    concurrency: 4,
    budgetUsd: 100,
    seed: 5,
  });
  await h.runner.start(exp.id);
  await waitFor(async () => (await h.ds.getRepository(Experiment).findOneByOrFail({ id: exp.id })).status === 'completed');
  return { exp, a, b, svc: new ComparisonService(h.ds) };
}

describe('ComparisonService on a mock experiment', () => {
  it('returns every metric with summaries, paired effect, interval, p-value, verdict and a per-task table', async () => {
    const h = await makeHarness();
    const { exp, a, b, svc } = await finished(h);
    const r = await svc.comparison(exp.id, {}, 1000);
    expect(r).toMatchObject({ experimentId: exp.id, baselineConfigId: a.id, adapter: 'mock', complete: true, seed: 5, repeats: 4 });
    expect(r.metrics.map((m) => m.key)).toEqual([
      'pass_rate',
      'score',
      'cost_usd',
      'duration_ms',
      'tokens',
      'tool_calls',
      'cost_per_success',
    ]);

    const pass = r.metrics[0]!;
    expect(pass.primary).toBe(true);
    expect(pass.configs.map((c) => c.configId)).toEqual([a.id, b.id]);
    expect(pass.configs[0]).toMatchObject({ tasks: 12, usedTrials: 48, excludedTrials: 0, infraErrors: 0, trialCounts: { scored: 48 } });
    const cmp = pass.comparisons[0]!;
    expect(cmp).toMatchObject({ configId: b.id, pairedTasks: 12, verdict: 'better', pMethod: 'exact' });
    expect(cmp.effect).toBeGreaterThan(0.2);
    expect(cmp.lo).toBeGreaterThan(0);
    expect(cmp.pValue).toBeLessThan(0.05);
    expect(cmp.pAdjusted).toBe(cmp.pValue); // one comparison: Holm changes nothing
    expect(cmp.summary).toMatch(
      /^with skills is better than baseline on pass rate: \+\d+\.\d points \(95% CI \+\d+\.\d to \+\d+\.\d points, p = [0-9.<  ]+\), 12 tasks x 4 repeats\.$/,
    );
    expect(cmp.perTask).toHaveLength(12);
    expect(pass.exploratory).toBe(false);
    expect(cmp.sensitivity).toMatchObject({ verdict: 'better' });
    expect(cmp.warning).toBeNull();
    expect(cmp.nonZeroTasks).toBeGreaterThan(0);
    // secondary metrics are exploratory: effect and interval, no verdict word
    for (const m of r.metrics.filter((x) => !x.primary && !x.plainFigureOnly)) {
      expect(m.exploratory).toBe(true);
      expect(m.comparisons[0]!.verdict).toBeNull();
      expect(m.comparisons[0]!.summary).toMatch(/^(Exploratory, no verdict|Not enough data)/);
    }
    // cost per successful trial is a plain figure per configuration: no interval, no p-value, no comparison
    const cps = r.metrics.find((x) => x.key === 'cost_per_success')!;
    expect(cps).toMatchObject({ plainFigureOnly: true, exploratory: true, comparisons: [] });
    expect(cps.configs.every((c) => c.lo === null && c.hi === null && (c.estimate ?? 0) > 0)).toBe(true);

    const rows = Object.fromEntries(r.tasks.map((t) => [t.key, t]));
    expect(r.tasks).toHaveLength(12);
    expect(rows['skill-0']?.versusBaseline[b.id]?.status).toMatch(/improved|same/);
    const flakyOrNot = r.tasks.every((t) =>
      Object.values(t.configs).every((c) => c.flaky === (c.passFraction !== null && c.passFraction > 0 && c.passFraction < 1)),
    );
    expect(flakyOrNot).toBe(true);
  });

  it('breaks the pass rate down per task category and can filter everything to one category', async () => {
    const h = await makeHarness();
    const { exp, b, svc } = await finished(h);
    const r = await svc.comparison(exp.id, {}, 500);
    expect(r.availableCategories).toEqual(['reasoning', 'skill']);
    expect(r.categories.map((c) => [c.category, c.tasks])).toEqual([
      ['reasoning', 4],
      ['skill', 8],
    ]);
    const skill = r.categories.find((c) => c.category === 'skill')!;
    expect(skill.metric.key).toBe('pass_rate');
    expect(skill.metric.comparisons[0]).toMatchObject({ configId: b.id, pairedTasks: 8, verdict: null }); // per-category results are exploratory: no verdict word
    expect(skill.metric.exploratory).toBe(true);
    expect(skill.metric.comparisons[0]!.summary).toMatch(/^Exploratory, no verdict/);
    expect(r.categories.find((c) => c.category === 'reasoning')!.metric.comparisons[0]).toMatchObject({ pairedTasks: 4, verdict: null });

    const only = await svc.comparison(exp.id, { category: 'skill', metric: 'pass_rate' }, 500);
    expect(only).toMatchObject({ category: 'skill', categories: [] });
    expect(only.tasks).toHaveLength(8);
    expect(only.metrics[0]!.comparisons[0]).toMatchObject({ pairedTasks: 8 });
    await expect(svc.comparison(exp.id, { category: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('is deterministic: the same experiment gives the identical response', async () => {
    const h = await makeHarness();
    const { exp, svc } = await finished(h);
    expect(await svc.comparison(exp.id, {}, 500)).toEqual(await svc.comparison(exp.id, {}, 500));
  });

  it('excludes infrastructure-error trials from the analysis and shows them in the counts', async () => {
    const h = await makeHarness();
    const { exp, a, b, svc } = await finished(h);
    const trials = await h.ds.getRepository(Trial).find({ where: { experimentId: exp.id, configId: a.id }, order: { ord: 'ASC' } });
    // 3 infra errors spread over different tasks, and ALL 4 trials of one task for the baseline
    const oneTask = trials[0]!.taskId;
    const victims = [...trials.filter((t) => t.taskId === oneTask), trials.find((t) => t.taskId !== oneTask)!];
    for (const t of victims)
      await h.ds
        .getRepository(Trial)
        .update({ id: t.id }, { status: 'infra_error', passed: null, score: null, errorKind: 'infra_no_tokens' });

    const r = await svc.comparison(exp.id, { metric: 'pass_rate' }, 500);
    const base = r.metrics[0]!.configs.find((c) => c.configId === a.id)!;
    expect(base).toMatchObject({ infraErrors: 5, excludedTrials: 5, usedTrials: 43, tasks: 11 });
    expect(base.trialCounts).toMatchObject({ scored: 43, infra_error: 5 });
    expect(r.metrics[0]!.configs.find((c) => c.configId === b.id)).toMatchObject({ infraErrors: 0, usedTrials: 48, tasks: 12 });
    const cmp = r.metrics[0]!.comparisons[0]!;
    expect(base.infraShare).toBeCloseTo(5 / 48);
    expect(cmp.warning).toMatch(/excluded at different rates/); // 10.4% of the baseline's finished trials
    expect(cmp.summary).toContain('Warning');
    expect(cmp.sensitivity?.verdict).toBeDefined();
    expect(cmp).toMatchObject({ pairedTasks: 11, tasksOnlyInOther: 1, tasksOnlyInBaseline: 0 });
    expect(cmp.perTask.map((t) => t.taskId)).not.toContain(oneTask);
    const row = r.tasks.find((t) => t.taskId === oneTask)!;
    expect(row.configs[a.id]).toMatchObject({ scored: 0, passFraction: null, infraErrors: 4 });
    expect(row.versusBaseline[b.id]).toMatchObject({ status: 'unknown', delta: null });
  });

  it('cost metrics skip scored trials without a price and say so', async () => {
    const h = await makeHarness();
    const { exp, a, svc } = await finished(h);
    await h.ds.getRepository(Trial).update({ experimentId: exp.id, configId: a.id }, { costUsd: null });
    const r = await svc.comparison(exp.id, { metric: 'cost_usd' }, 300);
    const base = r.metrics[0]!.configs.find((c) => c.configId === a.id)!;
    expect(base).toMatchObject({ usedTrials: 0, tasks: 0, estimate: null, lo: null, excludedTrials: 48 });
    expect(r.metrics[0]!.comparisons[0]).toMatchObject({ verdict: null, pairedTasks: 0 });
    expect(r.metrics[0]!.comparisons[0]!.summary).toMatch(/^Not enough data/);
  });

  it('rejects an unknown metric and a baseline that is not part of the experiment', async () => {
    const h = await makeHarness();
    const { exp, svc } = await finished(h, 1);
    await expect(svc.comparison(exp.id, { metric: 'vibes' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(svc.comparison(exp.id, { baseline: '00000000-0000-4000-8000-000000000001' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(svc.comparison('nope', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('can use another configuration as the baseline (the sign of the effect flips)', async () => {
    const h = await makeHarness();
    const { exp, a, b, svc } = await finished(h);
    const r = await svc.comparison(exp.id, { baseline: b.id, metric: 'pass_rate' }, 500);
    expect(r.baselineConfigId).toBe(b.id);
    expect(r.metrics[0]!.comparisons[0]).toMatchObject({ configId: a.id, verdict: 'worse' });
  });
});

describe('verdict sentence when few tasks differ', () => {
  it('says that only k tasks differ and that no verdict is possible, and prints no detectable-effect figure', async () => {
    const adapter = {
      name: 'mock' as const,
      version: () => Promise.resolve(null),
      async *runStep(ctx: { task: { key: string }; config: { maxTurns: number } }) {
        const wrong = ctx.config.maxTurns === 200 && ['t0', 't1'].includes(ctx.task.key); // the second arm fails two tasks
        yield { type: 'text' as const, text: 'x', timestamp: 1 };
        yield {
          type: 'result' as const,
          session_id: 'local-x',
          exit_code: 0,
          text: wrong ? 'no' : 'ok',
          tokens: { input: 100, output: 10, total: 110, cache_read: 0, cache_write: 0 },
          duration_ms: 1,
          timestamp: 2,
        };
      },
    };
    const h = await makeHarness({ adapter: () => adapter as never });
    const { set } = await seedTaskSet(
      h.ds,
      Array.from({ length: 10 }, (_, i) => ({ key: `t${i}`, expected: 'ok' })),
    );
    const a = await seedConfig(h.ds, 'A', { maxTurns: 100 });
    const b = await seedConfig(h.ds, 'B', { maxTurns: 200 });
    const exp = await h.experiments.create({
      name: 'few',
      taskSetId: set.id,
      baselineConfigId: a.id,
      configIds: [b.id],
      repeats: 3,
      concurrency: 4,
      budgetUsd: 1,
      seed: 1,
    });
    await h.runner.start(exp.id);
    await waitFor(async () => (await h.ds.getRepository(Experiment).findOneByOrFail({ id: exp.id })).status === 'completed');
    const r = await new ComparisonService(h.ds).comparison(exp.id, { metric: 'pass_rate', categories: '0' });
    const row = r.metrics[0]!.comparisons[0]!;
    expect(row).toMatchObject({ pairedTasks: 10, nonZeroTasks: 2, minAchievableP: 0.5, detectableShift: null, verdict: 'not_enough_data' });
    expect(row.summary).toMatch(/^Only 2 of 10 paired tasks differ between .* so no verdict is possible with this sample/);
    expect(row.summary).toContain('2/2^2 = 0.500');
    expect(row.summary).not.toMatch(/detect a difference|80%/);
  });
});

describe('buildCells', () => {
  it('only uses scored trials and counts scored trials that have no value for the metric', () => {
    const t = (status: string, passed: boolean | null, taskId = 'x', costUsd: number | null = 1) =>
      ({ status, passed, taskId, costUsd, score: passed ? 1 : 0 }) as unknown as Trial;
    const trials = [
      t('scored', true),
      t('scored', false),
      t('infra_error', null),
      t('cancelled', null),
      t('pending', null),
      t('scored', true, 'y', null),
    ];
    expect(buildCells(trials, metricByKey('pass_rate')!)).toMatchObject({ used: 3, noValue: 0 });
    const cost = buildCells(trials, metricByKey('cost_usd')!);
    expect(cost).toMatchObject({ used: 2, noValue: 1 });
    expect([...cost.cells.keys()]).toEqual(['x']);
  });
});
