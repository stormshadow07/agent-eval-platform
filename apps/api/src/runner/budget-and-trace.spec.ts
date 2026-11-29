import type { StreamEvent } from '@evals/shared';
import { Experiment, Trial, TrialEvent } from '../db/entities';
import { AgentAdapter } from './adapter';
import { Harness, makeHarness, seedConfig, seedTaskSet, waitFor } from '../testing/harness.test-util';

const ts = (n: number) => 1000 + n;

/** An adapter that streams many text deltas around a tool call, and reports cache tokens, like a real Hermes run. */
const streamy: AgentAdapter = {
  name: 'mock',
  version: () => Promise.resolve(null),
  async *runStep(): AsyncGenerator<StreamEvent> {
    yield { type: 'system', subtype: 'init', model: '', session_id: '', timestamp: ts(0) };
    for (const [i, t] of ['I will', ' count', ' the lines', '.'].entries()) yield { type: 'text', text: t, timestamp: ts(1 + i) };
    yield { type: 'tool_use', name: 'read_file', tool_call_id: 'c1', input: { path: 'data.txt' }, timestamp: ts(10) };
    yield { type: 'tool_result', name: 'read_file', tool_call_id: 'c1', output: '{}', duration_ms: 5, is_error: false, timestamp: ts(11) };
    for (const [i, t] of ['\n\n', 'o', 'k'].entries()) yield { type: 'text', text: t, timestamp: ts(20 + i) };
    yield {
      type: 'result',
      session_id: 'local-' + 'a'.repeat(64),
      exit_code: 0,
      text: 'ok\n\n⚠️ File-mutation verifier: 1 file edit(s) FAILED this turn',
      tokens: { input: 7000, output: 100, total: 7100, cache_read: 4000, cache_write: 2000 },
      duration_ms: 10,
      timestamp: ts(30),
    };
  },
};

let counter = 0;
async function oneTrial(h: Harness, adapter?: 'mock' | 'hermes') {
  const { set } = await seedTaskSet(h.ds, [{ key: 'a', expected: 'ok' }]);
  const n = ++counter; // unique maxTurns, so every call gets new (content-addressed) configurations
  const a = await seedConfig(h.ds, 'A', { maxTurns: 100 + n });
  const b = await seedConfig(h.ds, 'B', { maxTurns: 200 + n });
  return h.experiments.create({
    name: 'e',
    taskSetId: set.id,
    baselineConfigId: a.id,
    configIds: [b.id],
    repeats: 3,
    concurrency: 1,
    budgetUsd: 100,
    seed: 1,
    adapter,
  });
}
const status = async (h: Harness, id: string) => (await h.ds.getRepository(Experiment).findOneByOrFail({ id })).status;

describe('trace storage and token accounting', () => {
  it('merges runs of text deltas into one stored text event, in order, and tolerates the verifier warning when scoring', async () => {
    const h = await makeHarness({ adapter: () => streamy });
    const exp = await oneTrial(h);
    await h.runner.start(exp.id);
    await waitFor(async () => (await status(h, exp.id)) === 'completed');
    const t = await h.ds.getRepository(Trial).findOneOrFail({ where: { experimentId: exp.id }, order: { ord: 'ASC' } });
    const events = await h.ds.getRepository(TrialEvent).find({ where: { trialId: t.id }, order: { seq: 'ASC' } });
    expect(events.map((e) => e.type)).toEqual(['prompt', 'system', 'text', 'tool_use', 'tool_result', 'text', 'result']);
    expect(events[2]).toMatchObject({ ts: ts(1), payload: { text: 'I will count the lines.' } });
    expect(events[5]?.payload).toEqual({ text: '\n\nok' });
    expect(t).toMatchObject({
      status: 'scored',
      passed: true,
      toolCallCount: 1,
      finalText: expect.stringContaining('File-mutation verifier'),
    });
  });

  it('stores input, output, cache read and cache write tokens, the session id, and a cost from the frozen price snapshot', async () => {
    const h = await makeHarness({ adapter: () => streamy });
    const exp = await oneTrial(h);
    await h.runner.start(exp.id);
    await waitFor(async () => (await status(h, exp.id)) === 'completed');
    const t = await h.ds.getRepository(Trial).findOneOrFail({ where: { experimentId: exp.id }, order: { ord: 'ASC' } });
    expect(t).toMatchObject({
      tokensIn: 7000,
      tokensOut: 100,
      cacheReadTokens: 4000,
      cacheWriteTokens: 2000,
      sessionId: 'local-' + 'a'.repeat(64),
    });
    const p = h.cfg.prices['claude-haiku-4-5'] as { inputPerM: number; outputPerM: number; cacheReadPerM: number; cacheWritePerM: number };
    expect(t.costUsd).toBeCloseTo((1000 * p.inputPerM + 100 * p.outputPerM + 4000 * p.cacheReadPerM + 2000 * p.cacheWritePerM) / 1e6, 10); // 1000 uncached = 7000 - 4000 - 2000
    expect(t.configSnapshot.pricing).toEqual(p);
  });

  it('a model without a price entry gets a null cost, not a guess', async () => {
    const h = await makeHarness({ adapter: () => streamy });
    const { set } = await seedTaskSet(h.ds, [{ key: 'a', expected: 'ok' }]);
    const a = await seedConfig(h.ds, 'A', { model: 'unpriced-model' });
    const b = await seedConfig(h.ds, 'B', { model: 'unpriced-model', maxTurns: 9 });
    const exp = await h.experiments.create({
      name: 'e',
      taskSetId: set.id,
      baselineConfigId: a.id,
      configIds: [b.id],
      repeats: 1,
      concurrency: 1,
      budgetUsd: 1,
      seed: 1,
    });
    await h.runner.start(exp.id);
    await waitFor(async () => (await status(h, exp.id)) === 'completed');
    const rows = await h.ds.getRepository(Trial).findBy({ experimentId: exp.id });
    expect(rows.every((t) => t.costUsd === null && t.configSnapshot.pricing === null)).toBe(true);
  });
});

describe('experiment adapter', () => {
  it('defaults from the server config and can be chosen per experiment', async () => {
    const h = await makeHarness({ cfg: { adapter: 'mock' } });
    expect((await oneTrial(h)).adapter).toBe('mock');
    expect((await oneTrial(h, 'hermes')).adapter).toBe('hermes');
  });

  it('refuses to start a hermes experiment when the binary or key is unavailable, without touching the experiment', async () => {
    const h = await makeHarness();
    const exp = await oneTrial(h, 'hermes');
    await expect(h.runner.start(exp.id)).rejects.toMatchObject({ code: 'ADAPTER_UNAVAILABLE' });
    expect(await status(h, exp.id)).toBe('draft');
  });
});

describe('budget', () => {
  it('pauses a running experiment when spend reaches the budget, then continues after resume with a higher budget', async () => {
    const h = await makeHarness({ adapter: () => streamy });
    (h.runner as unknown as { adapters: { hermes: unknown } }).adapters.hermes = {
      probe: () => Promise.resolve({ available: true, version: 'x' }),
    };
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real-12345';
    const exp = await oneTrial(h, 'hermes'); // the budget guard applies to real (hermes) experiments; mock spends no money
    await h.ds.getRepository(Experiment).update({ id: exp.id }, { budgetUsd: 0.000001 });
    await h.runner.start(exp.id, { confirm: true });
    await waitFor(async () => (await status(h, exp.id)) === 'paused');
    await h.runner.idle(exp.id);
    const paused = await h.ds.getRepository(Experiment).findOneByOrFail({ id: exp.id });
    expect(paused.statusNote).toMatch(/Paused: spent .* reached the budget/);
    const c = await h.runner.counts(exp.id);
    expect(c.scored).toBeGreaterThan(0);
    expect(c.pending).toBeGreaterThan(0);

    await h.runner.resume(exp.id, { budgetUsd: 50 });
    await waitFor(async () => (await status(h, exp.id)) === 'completed');
    delete process.env.ANTHROPIC_API_KEY;
    expect(await h.runner.counts(exp.id)).toMatchObject({ scored: 6, pending: 0 });
  });

  it('estimates from the spike range when there is no history, and refuses a start above budget unless confirmed', async () => {
    const h = await makeHarness({ adapter: () => streamy });
    const registry = (h.runner as unknown as { adapters: { hermes: unknown } }).adapters;
    registry.hermes = { probe: () => Promise.resolve({ available: true, version: 'x' }) };
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    try {
      const exp = await oneTrial(h, 'hermes');
      await h.ds.getRepository(Experiment).update({ id: exp.id }, { budgetUsd: 0.05 }); // 6 trials x up to $0.021 = $0.126
      const est = await h.runner['estimates'].estimate(exp.id);
      expect(est.pendingTrials).toBe(6);
      expect(est.totalUsd).toEqual({ low: 6 * 0.004, expected: 6 * 0.013, high: 6 * 0.021 });
      expect(est.perConfig.every((c) => c.basis === 'spike')).toBe(true);
      await expect(h.runner.start(exp.id)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDS' });
      expect(await status(h, exp.id)).toBe('draft');
      await h.runner.start(exp.id, { confirm: true });
      await waitFor(async () => (await status(h, exp.id)) !== 'draft');
      await h.runner.idle(exp.id);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it('estimates from past trials of the same configuration once there are enough', async () => {
    const h = await makeHarness({ adapter: () => streamy });
    const first = await oneTrial(h);
    await h.runner.start(first.id);
    await waitFor(async () => (await status(h, first.id)) === 'completed');
    const second = await oneTrial(h);
    const est = await h.runner['estimates'].estimate(second.id);
    expect(est.perConfig.every((c) => c.basis === 'history')).toBe(true);
    expect(est.totalUsd?.expected).toBeGreaterThan(0);
  });
});
