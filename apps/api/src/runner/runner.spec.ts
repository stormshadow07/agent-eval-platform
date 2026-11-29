import { AgentAdapter, AttemptContext } from './adapter';
import { MockAdapter } from './mock.adapter';
import { Experiment, ScoreResult, Trial, TrialEvent } from '../db/entities';
import { Harness, makeHarness, seedConfig, seedTaskSet, waitFor, TaskDef } from '../testing/harness.test-util';

async function setup(tasks: TaskDef[], h: Harness, opts: { repeats?: number; concurrency?: number; configs?: number } = {}) {
  const { set } = await seedTaskSet(h.ds, tasks);
  const a = await seedConfig(h.ds, 'A');
  const others = [];
  for (let i = 0; i < (opts.configs ?? 2) - 1; i++) others.push(await seedConfig(h.ds, `B${i}`, { maxTurns: 11 + i }));
  const exp = await h.experiments.create({
    name: 'e',
    taskSetId: set.id,
    baselineConfigId: a.id,
    configIds: others.map((c) => c.id),
    repeats: opts.repeats ?? 1,
    concurrency: opts.concurrency ?? 2,
    budgetUsd: 1,
    seed: 7,
  });
  return exp;
}
const status = async (h: Harness, id: string) => (await h.ds.getRepository(Experiment).findOneByOrFail({ id })).status;
const trials = (h: Harness, id: string) => h.ds.getRepository(Trial).find({ where: { experimentId: id }, order: { ord: 'ASC' } });
const run = async (h: Harness, id: string) => {
  await h.runner.start(id);
  await waitFor(async () => (await status(h, id)) === 'completed');
  return trials(h, id);
};

describe('runner', () => {
  it('expands tasks x configs x repeats into pending trials', async () => {
    const h = await makeHarness();
    const exp = await setup([{ key: 'a' }, { key: 'b' }, { key: 'c' }], h, { repeats: 4, configs: 3 });
    expect(exp.trialCount).toBe(3 * 3 * 4);
    const rows = await trials(h, exp.id);
    expect(rows).toHaveLength(36);
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(['pending']));
    expect(rows[0]?.repeatIndex).toBe(0);
    expect(rows[35]?.repeatIndex).toBe(3);
    expect((rows[0]?.configSnapshot as { model: string }).model).toBe('claude-haiku-4-5');
  });

  it('creates experiments concurrently without colliding transactions', async () => {
    const h = await makeHarness();
    const { set } = await seedTaskSet(h.ds, [{ key: 'a' }]);
    const a = await seedConfig(h.ds, 'A');
    const b = await seedConfig(h.ds, 'B', { maxTurns: 12 });
    const mk = (name: string) =>
      h.experiments.create({
        name,
        taskSetId: set.id,
        baselineConfigId: a.id,
        configIds: [b.id],
        repeats: 3,
        concurrency: 2,
        budgetUsd: 1,
        seed: 1,
      });
    const made = await Promise.all([mk('1'), mk('2'), mk('3')]);
    expect(made.map((m) => m.trialCount)).toEqual([6, 6, 6]);
  });

  it('runs an experiment to completion, storing events and score results', async () => {
    const h = await makeHarness();
    const exp = await setup(
      [
        { key: 'a', expected: 'ok' },
        { key: 'b', expected: 'ok' },
      ],
      h,
      { repeats: 2 },
    );
    const rows = await run(h, exp.id);
    expect(rows).toHaveLength(8);
    expect(rows.every((t) => t.status === 'scored' && t.passed === true && t.score === 1 && t.attempt === 1)).toBe(true);
    const events = await h.ds.getRepository(TrialEvent).find({ where: { trialId: rows[0]?.id }, order: { seq: 'ASC' } });
    expect(events.map((e) => e.type)[0]).toBe('prompt');
    expect(events.map((e) => e.type)).toContain('system');
    expect(events.at(-1)?.type).toBe('result');
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
    expect(await h.ds.getRepository(ScoreResult).countBy({ trialId: rows[0]?.id })).toBe(1);
    expect(rows[0]?.tokensIn).toBeGreaterThan(0);
    // cost = tokens x the price snapshot frozen into the trial (mock tokens, so it is only arithmetic)
    expect(rows[0]?.costUsd).toBeGreaterThan(0);
    expect(rows[0]?.cacheReadTokens).toBe(0);
    const counts = await h.runner.counts(exp.id);
    expect(counts).toMatchObject({ total: 8, scored: 8, passed: 8, pending: 0 });
  });

  it('records a wrong answer as a scored failure with a readable reason, without retrying', async () => {
    const h = await makeHarness();
    const exp = await setup([{ key: 'w', prompts: ['q [mock:wrong]'] }], h, { configs: 2 });
    const rows = await run(h, exp.id);
    for (const t of rows) {
      expect(t).toMatchObject({ status: 'scored', passed: false, score: 0, errorKind: 'wrong_answer', attempt: 1 });
    }
    const sr = await h.ds.getRepository(ScoreResult).findOneByOrFail({ trialId: rows[0]?.id });
    expect(sr.reason).toMatch(/does not contain "ok"/);
  });

  it('turn-budget exhaustion is an agent failure (exit 1, tokens > 0): scored 0, not retried', async () => {
    const h = await makeHarness();
    const exp = await setup([{ key: 'b', prompts: ['q [mock:budget]'] }], h);
    const [t] = await run(h, exp.id);
    expect(t).toMatchObject({ status: 'scored', passed: false, score: 0, errorKind: 'turn_budget', exitCode: 1, attempt: 1 });
    expect(t?.tokensIn).toBeGreaterThan(0);
  });

  describe('infrastructure errors', () => {
    it('retries and recovers: infra on attempt 1, success on attempt 2', async () => {
      const h = await makeHarness();
      const exp = await setup([{ key: 'r', prompts: ['q [mock:infra-once]'] }], h);
      const rows = await run(h, exp.id);
      expect(rows.map((t) => [t.status, t.attempt, t.passed])).toEqual([
        ['scored', 2, true],
        ['scored', 2, true],
      ]);
      // events of the failed attempt are discarded, so the trace shows one clean attempt
      const events = await h.ds.getRepository(TrialEvent).find({ where: { trialId: rows[0]?.id } });
      expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
    });

    it('gives up after 1 + infraRetries attempts and marks infra_error (excluded, not an agent failure)', async () => {
      const h = await makeHarness();
      const exp = await setup([{ key: 'x', prompts: ['q [mock:infra]'] }], h);
      const rows = await run(h, exp.id);
      for (const t of rows) {
        expect(t).toMatchObject({ status: 'infra_error', attempt: 3, errorKind: 'infra_no_tokens', passed: null, score: null });
        expect(t.errorMessage).toMatch(/overloaded/);
      }
      expect(await h.runner.counts(exp.id)).toMatchObject({ infra_error: 2, scored: 0, passed: 0 });
    });

    it('treats an adapter that throws as an infra error and retries it', async () => {
      let calls = 0;
      const h = await makeHarness({
        adapter: () => ({
          name: 'mock',
          version: () => Promise.resolve(null),
          // eslint-disable-next-line require-yield
          async *runStep() {
            calls++;
            throw new Error('spawn ENOENT');
          },
        }),
      });
      const exp = await setup([{ key: 's' }], h, { configs: 2 });
      const rows = await run(h, exp.id);
      expect(
        rows.every((t) => t.status === 'infra_error' && t.errorKind === 'infra_spawn' && /spawn ENOENT/.test(t.errorMessage ?? '')),
      ).toBe(true);
      expect(calls).toBe(2 * 3);
    });
  });

  describe('timeout', () => {
    it('a hang with no output is an infra error once the start-up allowance runs out (retried, then excluded)', async () => {
      const h = await makeHarness({ cfg: { startupAllowanceSec: 0.05 } });
      const exp = await setup([{ key: 'h', prompts: ['q [mock:hang]'], timeoutSec: 0.05 }], h, { configs: 1 });
      const [t] = await run(h, exp.id);
      expect(t).toMatchObject({ status: 'infra_error', errorKind: 'infra_timeout', attempt: 3 });
    });

    it('a stall after output is an agent failure: scored 0, not retried', async () => {
      const h = await makeHarness();
      const exp = await setup([{ key: 'st', prompts: ['q [mock:stall]'], timeoutSec: 0.05 }], h, { configs: 1 });
      const [t] = await run(h, exp.id);
      expect(t).toMatchObject({ status: 'scored', passed: false, score: 0, errorKind: 'timeout', attempt: 1 });
      const sr = await h.ds.getRepository(ScoreResult).findOneByOrFail({ trialId: t?.id });
      expect(sr).toMatchObject({ scorerType: 'runner' });
      expect(sr.reason).toMatch(/Timed out 0.05s after the first model output/);
    });

    it('enforces the timeout even when the adapter ignores the abort signal', async () => {
      const never = (): AgentAdapter => ({
        name: 'mock',
        version: () => Promise.resolve(null),
        runStep: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }),
      });
      const h = await makeHarness({ adapter: never, cfg: { infraRetries: 0, startupAllowanceSec: 0.05 } });
      const exp = await setup([{ key: 'n', timeoutSec: 0.05 }], h, { configs: 1 });
      const [t] = await run(h, exp.id);
      expect(t).toMatchObject({ status: 'infra_error', errorKind: 'infra_timeout' });
    });
  });

  it('runs multi-step tasks in order and scores the last answer', async () => {
    const h = await makeHarness();
    const exp = await setup([{ key: 'm', prompts: ['tell [mock:pass]', 'ask [mock:pass]'], expected: 'ok' }], h, { configs: 1 });
    const [t] = await run(h, exp.id);
    expect(t).toMatchObject({ status: 'scored', passed: true });
    const events = await h.ds.getRepository(TrialEvent).find({ where: { trialId: t?.id }, order: { seq: 'ASC' } });
    expect(events.filter((e) => e.type === 'prompt').map((e) => e.stepIndex)).toEqual([0, 1]);
    expect(events.filter((e) => e.type === 'result')).toHaveLength(2);
  });

  it('never runs more trials at once than the experiment concurrency', async () => {
    let live = 0;
    let max = 0;
    const h = await makeHarness({
      cfg: { mock: { latencyMs: 15, infraRate: 0, hangRate: 0, budgetRate: 0 } },
      adapter: (cfg) => {
        const inner = new MockAdapter(cfg.mock);
        return {
          name: 'mock',
          version: () => inner.version(),
          async *runStep(ctx: AttemptContext, step) {
            live++;
            max = Math.max(max, live);
            try {
              yield* inner.runStep(ctx, step);
            } finally {
              live--;
            }
          },
        };
      },
    });
    const exp = await setup([{ key: 'a' }, { key: 'b' }, { key: 'c' }], h, { repeats: 2, concurrency: 3 });
    await run(h, exp.id);
    expect(max).toBe(3);
  });

  describe('cancel and resume', () => {
    it('cancel stops in-flight and pending trials; resume finishes them', async () => {
      const h = await makeHarness({ cfg: { mock: { latencyMs: 40, infraRate: 0, hangRate: 0, budgetRate: 0 } } });
      const exp = await setup([{ key: 'a' }, { key: 'b' }, { key: 'c' }], h, { repeats: 2, concurrency: 1 });
      await h.runner.start(exp.id);
      await waitFor(async () => (await h.runner.counts(exp.id)).running === 1);
      await h.runner.cancel(exp.id);
      await h.runner.idle(exp.id);
      const c = await h.runner.counts(exp.id);
      expect(await status(h, exp.id)).toBe('cancelled');
      expect(c.cancelled).toBeGreaterThan(0);
      expect(c.running).toBe(0);
      expect(c.pending).toBe(0);

      await h.runner.resume(exp.id);
      await waitFor(async () => (await status(h, exp.id)) === 'completed');
      expect(await h.runner.counts(exp.id)).toMatchObject({ scored: 12, cancelled: 0, total: 12 });
    });

    it('rejects start on a non-draft experiment', async () => {
      const h = await makeHarness();
      const exp = await setup([{ key: 'a' }], h);
      await run(h, exp.id);
      await expect(h.runner.start(exp.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    });
  });

  describe('resume on boot', () => {
    it('resets running trials to pending and finishes the experiment in a fresh runner', async () => {
      const first = await makeHarness();
      const exp = await setup([{ key: 'a' }, { key: 'b' }], first, { repeats: 2 });
      // Simulate a crash: experiment running, one trial mid-flight (attempt 1), others pending.
      await first.ds.getRepository(Experiment).update({ id: exp.id }, { status: 'running' });
      const [victim] = await trials(first, exp.id);
      await first.ds.getRepository(Trial).update({ id: victim?.id }, { status: 'running', attempt: 1, startedAt: new Date() });
      await first.ds.getRepository(TrialEvent).insert({ trialId: victim?.id, seq: 0, stepIndex: 0, ts: 1, type: 'prompt', payload: {} });

      const second = await makeHarness({ ds: first.ds }); // same database, new process
      await second.runner.onApplicationBootstrap();
      await waitFor(async () => (await status(second, exp.id)) === 'completed');
      const rows = await trials(second, exp.id);
      expect(rows.every((t) => t.status === 'scored')).toBe(true);
      expect(rows.find((t) => t.id === victim?.id)?.attempt).toBe(2); // the interrupted attempt counted
    });

    it('turns a trial interrupted on its final attempt into infra_error instead of looping forever', async () => {
      const first = await makeHarness();
      const exp = await setup([{ key: 'a' }], first, { configs: 1 });
      await first.ds.getRepository(Experiment).update({ id: exp.id }, { status: 'running' });
      const [t] = await trials(first, exp.id);
      await first.ds.getRepository(Trial).update({ id: t?.id }, { status: 'running', attempt: 3 });
      const second = await makeHarness({ ds: first.ds });
      await second.runner.onApplicationBootstrap();
      await waitFor(async () => (await status(second, exp.id)) === 'completed');
      expect((await trials(second, exp.id))[0]).toMatchObject({ status: 'infra_error', errorKind: 'infra_spawn' });
    });

    it('does not start draft or cancelled experiments on boot', async () => {
      const h = await makeHarness();
      const exp = await setup([{ key: 'a' }], h);
      await h.runner.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 50));
      expect(await status(h, exp.id)).toBe('draft');
      expect((await h.runner.counts(exp.id)).pending).toBe(2);
    });
  });
});
