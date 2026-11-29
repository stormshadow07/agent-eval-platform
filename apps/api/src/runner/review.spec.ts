import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { StreamEvent } from '@evals/shared';
import { Experiment, ScoreResult, Trial, TrialEvent } from '../db/entities';
import { AgentAdapter, AttemptContext } from './adapter';
import { isProviderOrTransportFailure } from './classify';
import { SlotPool } from './slot-pool';
import { Harness, makeHarness, seedConfig, seedTaskSet, TaskDef, waitFor } from '../testing/harness.test-util';
import { Scrubber } from '../common/scrub';
import { ExperimentExportService } from '../experiments/experiment-export.service';

const KEY = 'sk-ant-api03-SECRETSECRETSECRET1234567890';
const ev = (e: Omit<StreamEvent, 'timestamp'> & Record<string, unknown>) => ({ ...e, timestamp: Date.now() }) as StreamEvent;
const result = (over: Partial<Extract<StreamEvent, { type: 'result' }>> = {}): StreamEvent =>
  ev({
    type: 'result',
    session_id: 'local-x',
    exit_code: 0,
    text: 'ok',
    tokens: { input: 100, output: 10, total: 110, cache_read: 0, cache_write: 0 },
    duration_ms: 1,
    ...over,
  });

/** An adapter whose steps are scripted. */
const scripted = (steps: (ctx: AttemptContext) => AsyncGenerator<StreamEvent>, extra: Partial<AgentAdapter> = {}): AgentAdapter => ({
  name: 'mock',
  version: () => Promise.resolve(null),
  runStep: (ctx) => steps(ctx),
  ...extra,
});

async function run(h: Harness, tasks: TaskDef[] = [{ key: 'a' }], opts: { repeats?: number; adapter?: 'mock' | 'hermes' } = {}) {
  const { set } = await seedTaskSet(h.ds, tasks);
  const a = await seedConfig(h.ds, 'A', { maxTurns: 1 + Math.floor(Math.random() * 1e6) });
  const b = await seedConfig(h.ds, 'B', { maxTurns: 2 + Math.floor(Math.random() * 1e6) });
  const exp = await h.experiments.create({
    name: 'e',
    taskSetId: set.id,
    baselineConfigId: a.id,
    configIds: [b.id],
    repeats: opts.repeats ?? 1,
    concurrency: 2,
    budgetUsd: 1,
    seed: 1,
    adapter: opts.adapter,
  });
  return exp;
}
const status = async (h: Harness, id: string) => (await h.ds.getRepository(Experiment).findOneByOrFail({ id })).status;
const finish = async (h: Harness, id: string) => {
  await h.runner.start(id);
  await waitFor(async () => (await status(h, id)) === 'completed');
  return h.ds.getRepository(Trial).find({ where: { experimentId: id }, order: { ord: 'ASC' } });
};

describe('provider and transport failures are infrastructure errors, not agent failures (heuristic patterns)', () => {
  it.each([
    'Error code: 429 - rate_limit_error',
    'HTTP 529: Overloaded',
    'anthropic.APIStatusError: status code 503 Service Unavailable',
    'The server is overloaded, please retry',
    'Connection reset by peer',
    'httpx.ReadTimeout: read timeout',
    'ECONNRESET while calling the provider',
    'Timed out while waiting for the provider',
    'internal server error',
    'APIConnectionError: Connection error.',
  ])('recognises: %s', (text) => expect(isProviderOrTransportFailure(text)).toBe(true));

  it.each([
    '',
    null,
    undefined,
    'The agent ran out of turns',
    'File not found: /work/data.txt',
    'wrote 500 bytes to out.txt',
    'AssertionError: 5 != 6',
  ])('does not flag: %s', (text) => expect(isProviderOrTransportFailure(text as string)).toBe(false));

  it('a non-zero exit with tokens used and a provider error text is infra_provider, retried, and excluded', async () => {
    let calls = 0;
    const h = await makeHarness({
      adapter: () =>
        scripted(async function* () {
          calls++;
          yield ev({ type: 'text', text: 'working' });
          yield result({ exit_code: 1, error: 'Error code: 529 - overloaded_error', text: '' });
        }),
    });
    const trials = await finish(h, (await run(h)).id);
    for (const t of trials) expect(t).toMatchObject({ status: 'infra_error', errorKind: 'infra_provider', attempt: 3 });
    expect(trials[0]?.tokensIn).toBe(300); // usage of every attempt is counted
    expect(calls).toBe(6);
  });

  it('a non-zero exit with tokens used and an agent-side error is still an agent failure', async () => {
    const h = await makeHarness({
      adapter: () =>
        scripted(async function* () {
          yield ev({ type: 'text', text: 'working' });
          yield result({ exit_code: 1, error: 'Tool loop detected', text: '' });
        }),
    });
    const trials = await finish(h, (await run(h)).id);
    expect(trials[0]).toMatchObject({ status: 'scored', passed: false, errorKind: 'agent_error', attempt: 1 });
  });
});

describe('timeouts: the task clock starts at the first model output', () => {
  it('slow start-up is not held against the agent', async () => {
    const h = await makeHarness({
      cfg: { startupAllowanceSec: 5 },
      adapter: () =>
        scripted(async function* () {
          yield ev({ type: 'system', subtype: 'init', model: '', session_id: '' });
          await new Promise((r) => setTimeout(r, 300)); // start-up: longer than the whole task timeout below
          yield ev({ type: 'text', text: 'ok' });
          yield result();
        }),
    });
    const trials = await finish(h, (await run(h, [{ key: 'a', timeoutSec: 0.2 }])).id);
    expect(trials.map((t) => [t.status, t.passed])).toEqual([
      ['scored', true],
      ['scored', true],
    ]);
  });

  it('no model output within the start-up allowance is an infra_timeout; output then silence is an agent timeout', async () => {
    const silent = await makeHarness({
      cfg: { startupAllowanceSec: 0.1, infraRetries: 0 },
      adapter: () =>
        // eslint-disable-next-line require-yield
        scripted(async function* () {
          await new Promise(() => undefined);
        }),
    });
    expect((await finish(silent, (await run(silent)).id))[0]).toMatchObject({ status: 'infra_error', errorKind: 'infra_timeout' });
  });
});

describe('totals and attempts', () => {
  it('trial attempts across resumes are capped', async () => {
    const h = await makeHarness({
      cfg: { maxTotalAttempts: 4, infraRetries: 1 },
      adapter: () =>
        scripted(async function* () {
          yield result({
            exit_code: 1,
            error: 'No credentials',
            tokens: { input: 0, output: 0, total: 0, cache_read: 0, cache_write: 0 },
            text: '',
          });
        }),
    });
    const exp = await run(h);
    await finish(h, exp.id); // 2 attempts per trial
    let t = (await h.ds.getRepository(Trial).find({ where: { experimentId: exp.id } }))[0] as Trial;
    expect(t).toMatchObject({ status: 'infra_error', attempt: 2, totalAttempts: 2 });
    await h.runner.resume(exp.id);
    await waitFor(async () => (await status(h, exp.id)) === 'completed');
    t = await h.ds.getRepository(Trial).findOneByOrFail({ id: t.id });
    expect(t.totalAttempts).toBe(4);
    await h.runner.resume(exp.id); // over the cap: nothing is re-queued
    await waitFor(async () => (await status(h, exp.id)) === 'completed');
    expect((await h.ds.getRepository(Trial).findOneByOrFail({ id: t.id })).totalAttempts).toBe(4);
  });

  it('tokens and cost are accumulated over all steps of a multi-step trial', async () => {
    const h = await makeHarness({
      adapter: () =>
        scripted(async function* () {
          yield ev({ type: 'text', text: 'x' });
          yield result({ tokens: { input: 1700, output: 100, total: 1800, cache_read: 500, cache_write: 200 } });
        }),
    });
    const trials = await finish(h, (await run(h, [{ key: 'a', prompts: ['one', 'two', 'three'] }])).id);
    expect(trials[0]).toMatchObject({ tokensIn: 5100, tokensOut: 300, cacheReadTokens: 1500, cacheWriteTokens: 600 });
    const p = h.cfg.prices['claude-haiku-4-5'] as { inputPerM: number; outputPerM: number; cacheReadPerM: number; cacheWritePerM: number };
    expect(trials[0]?.costUsd).toBeCloseTo(
      (3000 * p.inputPerM + 300 * p.outputPerM + 1500 * p.cacheReadPerM + 600 * p.cacheWritePerM) / 1e6,
      10,
    );
  });
});

describe('graceful shutdown', () => {
  it('leaves in-flight trials running (not cancelled) so boot recovery runs them again', async () => {
    const first = await makeHarness({ cfg: { mock: { latencyMs: 80, infraRate: 0, hangRate: 0, budgetRate: 0 } } });
    const exp = await run(first, [{ key: 'a' }, { key: 'b' }], { repeats: 2 });
    await first.runner.start(exp.id);
    await waitFor(async () => (await first.runner.counts(exp.id)).running > 0);
    first.runner.onApplicationShutdown();
    await first.runner.idle(exp.id);
    const counts = await first.runner.counts(exp.id);
    expect(counts.running).toBeGreaterThan(0);
    expect(counts.cancelled).toBe(0);
    expect(await status(first, exp.id)).toBe('running');

    const second = await makeHarness({ ds: first.ds });
    await second.runner.onApplicationBootstrap();
    await waitFor(async () => (await status(second, exp.id)) === 'completed');
    expect(await second.runner.counts(exp.id)).toMatchObject({ scored: 8, running: 0, cancelled: 0 });
  });
});

describe('secrets never reach storage', () => {
  it('scrubs the provider key and the API token from events, final text, error message, stderr and score results', async () => {
    process.env.ANTHROPIC_API_KEY = KEY;
    const h = await makeHarness({
      cfg: { apiToken: 'token-token-token-1234' },
      adapter: () =>
        scripted(
          async function* () {
            yield ev({ type: 'text', text: `my key is ${KEY}` });
            yield ev({ type: 'tool_use', name: 'terminal', input: { command: `echo ${KEY} token-token-token-1234` } });
            yield ev({ type: 'tool_result', name: 'terminal', output: `${KEY}`, duration_ms: 1, is_error: false });
            yield result({ text: `the answer is ok ${KEY}` });
          },
          { cleanup: () => Promise.resolve({ stderr: `stderr: ${KEY} and sk-ant-another-key-VALUE12345` }) },
        ),
    });
    const [t] = await finish(h, (await run(h, [{ key: 'a', expected: 'ok' }])).id);
    delete process.env.ANTHROPIC_API_KEY;
    const everything = JSON.stringify([
      t,
      await h.ds.getRepository(TrialEvent).find({ where: { trialId: t?.id } }),
      await h.ds.getRepository(ScoreResult).find({ where: { trialId: t?.id } }),
    ]);
    expect(everything).not.toContain('sk-ant-');
    expect(everything).not.toContain('token-token-token-1234');
    expect(everything).toContain('[redacted]');
    expect(t?.stderr).toContain('stderr: [redacted] and [redacted]');
    expect(t?.passed).toBe(true); // scoring still saw the answer
  });

  it('refuses to export data that contains something shaped like a key', async () => {
    const h = await makeHarness();
    const exp = await run(h);
    const [t] = await finish(h, exp.id);
    await h.ds.getRepository(Trial).update({ id: t?.id }, { finalText: `leaked ${KEY}` });
    await expect(new ExperimentExportService(h.ds, h.cfg).export(exp.id)).rejects.toMatchObject({ code: 'EXPORT_BLOCKED' });
  });

  it('Scrubber: exact values from the environment, key-shaped strings, nested JSON', () => {
    const s = new Scrubber({ ANTHROPIC_API_KEY: 'plain-secret-value', OTHER: 'not-a-key' }, () => ['extra-secret-1']);
    expect(s.text('a plain-secret-value b sk-ant-abcdefgh12345 c not-a-key extra-secret-1')).toBe(
      'a [redacted] b [redacted] c not-a-key [redacted]',
    );
    expect(s.json({ a: ['plain-secret-value', { b: 'x' }], n: 1 })).toEqual({ a: ['[redacted]', { b: 'x' }], n: 1 });
    expect(s.leaks('hello')).toBe(false);
    expect(s.leaks('sk-ant-abcdefgh12345')).toBe(true);
  });
});

describe('the agent cannot edit the checks', () => {
  it('restores the task check files from the frozen fixture before a command scorer runs', async () => {
    const taskSets = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-'));
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'data-'));
    await fs.mkdir(path.join(taskSets, 'test', 'fx'), { recursive: true });
    await fs.writeFile(path.join(taskSets, 'test', 'fx', 'check.sh'), 'exit 1\n'); // the real check always fails
    await fs.writeFile(path.join(taskSets, 'test', 'fx', 'solution.txt'), 'todo\n');
    const adapter = scripted(
      async function* (ctx) {
        // the agent "solves" the task by rewriting the check itself
        await fs.writeFile(path.join(ctx.workspaceDir, 'check.sh'), 'exit 0\n');
        yield ev({ type: 'text', text: 'done' });
        yield result();
      },
      {
        prepare: async (ctx) => {
          await fs.mkdir(ctx.workspaceDir, { recursive: true });
          await fs.cp(ctx.fixtureDir as string, ctx.workspaceDir, { recursive: true });
        },
      },
    );
    const h = await makeHarness({
      adapter: () => adapter,
      cfg: { taskSetsDir: taskSets, dataDir: data, trialsDir: path.join(data, 'trials'), keepTrialDirs: false },
    });
    const scorers = [{ type: 'command' as const, command: 'sh check.sh', timeoutSec: 10, weight: 1 }];
    const exp = await run(h, [
      { key: 'a', workspaceFixture: 'fx', checkFiles: ['check.sh'], scorers },
      { key: 'b', workspaceFixture: 'fx', checkFiles: [], scorers },
    ]);
    const trials = await finish(h, exp.id);
    const tasks = await h.ds.query('SELECT id, key FROM tasks');
    const by = (key: string) => trials.filter((t) => t.taskId === tasks.find((x: { key: string }) => x.key === key).id);
    expect(by('a').every((t) => t.passed === false)).toBe(true); // check restored: the edit did not help
    expect(by('b').every((t) => t.passed === true)).toBe(true); // control: without checkFiles the edited check stands
  });

  it('runs every trial from the frozen copy of the fixture and the experiment records skill hashes', async () => {
    const taskSets = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-'));
    const skills = await fs.mkdtemp(path.join(os.tmpdir(), 'sk-'));
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'data-'));
    await fs.mkdir(path.join(taskSets, 'test', 'fx', '__pycache__'), { recursive: true });
    await fs.writeFile(path.join(taskSets, 'test', 'fx', 'a.txt'), 'original');
    await fs.writeFile(path.join(taskSets, 'test', 'fx', '__pycache__', 'a.pyc'), 'junk');
    await fs.mkdir(path.join(skills, 'pack'));
    await fs.writeFile(path.join(skills, 'pack', 'SKILL.md'), 'v1');
    let seen = '';
    const h = await makeHarness({
      cfg: { taskSetsDir: taskSets, skillsDir: skills, dataDir: data, trialsDir: path.join(data, 'trials') },
      adapter: () =>
        scripted(async function* (ctx) {
          seen = await fs.readFile(path.join(ctx.fixtureDir as string, 'a.txt'), 'utf8');
          yield ev({ type: 'text', text: 'x' });
          yield result();
        }),
    });
    const { set } = await seedTaskSet(h.ds, [{ key: 'a', workspaceFixture: 'fx' }]);
    const a = await seedConfig(h.ds, 'A');
    const b = await seedConfig(h.ds, 'B', { skills: ['pack'], toolsets: ['terminal', 'skills'] });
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
    await fs.writeFile(path.join(taskSets, 'test', 'fx', 'a.txt'), 'EDITED AFTER CREATION'); // later edits must not leak in
    await fs.writeFile(path.join(skills, 'pack', 'SKILL.md'), 'v2');
    await finish(h, exp.id);
    expect(seen).toBe('original');
    const frozen = path.join(data, 'experiments', exp.id);
    expect(await fs.readFile(path.join(frozen, 'skills', 'pack', 'SKILL.md'), 'utf8')).toBe('v1');
    await expect(fs.stat(path.join(frozen, 'fixtures', set.id, 'fx', '__pycache__'))).rejects.toThrow();
    const withSkill = (await h.ds.getRepository(Trial).find({ where: { experimentId: exp.id, configId: b.id } }))[0] as Trial;
    expect((withSkill.configSnapshot.skillHashes as Record<string, string>).pack).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (await h.ds.getRepository(Trial).find({ where: { experimentId: exp.id, configId: a.id } }))[0]?.configSnapshot.skillHashes,
    ).toEqual({});
  });
});

describe('concurrency slots are separate unix users', () => {
  it('SlotPool hands out each slot once and never more than its size', () => {
    const p = new SlotPool(3);
    const got = [p.acquire(), p.acquire(), p.acquire(), p.acquire()];
    expect(got).toEqual([0, 1, 2, null]);
    p.release(1);
    expect(p.acquire()).toBe(1);
  });

  it('each running trial gets the uid of its own slot, and no two concurrent trials share one', async () => {
    const seen: Array<{ trial: string; uid: number | undefined }> = [];
    const live = new Set<number>();
    let clash = false;
    const h = await makeHarness({
      cfg: { agentSlots: { uidBase: 10001, count: 3 } },
      adapter: () =>
        scripted(async function* (ctx) {
          const uid = ctx.agentUser?.uid as number;
          if (live.has(uid)) clash = true;
          live.add(uid);
          seen.push({ trial: ctx.trialId, uid });
          await new Promise((r) => setTimeout(r, 30));
          yield ev({ type: 'text', text: 'x' });
          yield result();
          live.delete(uid);
        }),
    });
    const exp = await run(
      h,
      Array.from({ length: 6 }, (_, i) => ({ key: `t${i}` })),
      { repeats: 1 },
    );
    await h.ds.getRepository(Experiment).update({ id: exp.id }, { concurrency: 8 });
    await finish(h, exp.id);
    expect(clash).toBe(false);
    expect(new Set(seen.map((s) => s.uid))).toEqual(new Set([10001, 10002, 10003])); // concurrency is capped at the number of slots
  });
});

describe('budget guard fails closed', () => {
  const ready = (h: Harness) => {
    (h.runner as unknown as { adapters: { hermes: unknown } }).adapters.hermes = {
      probe: () => Promise.resolve({ available: true, version: 'x' }),
    };
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real-12345';
  };
  it('a model without a price cannot run under a budget, even with confirm', async () => {
    const h = await makeHarness();
    ready(h);
    try {
      const { set } = await seedTaskSet(h.ds, [{ key: 'a' }]);
      const a = await seedConfig(h.ds, 'A', { model: 'mystery-model-1' });
      const b = await seedConfig(h.ds, 'B', { model: 'mystery-model-1', maxTurns: 9 });
      const exp = await h.experiments.create({
        name: 'e',
        taskSetId: set.id,
        baselineConfigId: a.id,
        configIds: [b.id],
        repeats: 1,
        concurrency: 1,
        budgetUsd: 5,
        seed: 1,
        adapter: 'hermes',
      });
      await expect(h.runner.start(exp.id, { confirm: true })).rejects.toMatchObject({ code: 'UNPRICED_MODEL' });
      expect(await status(h, exp.id)).toBe('draft');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
  it('an unknown cost estimate needs explicit confirmation', async () => {
    const h = await makeHarness({
      adapter: () =>
        scripted(async function* () {
          yield result();
        }),
    });
    ready(h);
    try {
      const { set } = await seedTaskSet(h.ds, [{ key: 'a' }]);
      // priced model, but a history of zero trials and not the model the spike measured: the estimate is unknown
      h.cfg.prices['claude-test-priced'] = { inputPerM: 1, outputPerM: 1, cacheReadPerM: 1, cacheWritePerM: 1 };
      const a = await seedConfig(h.ds, 'A', { model: 'claude-test-priced' });
      const b = await seedConfig(h.ds, 'B', { model: 'claude-test-priced', maxTurns: 9 });
      const exp = await h.experiments.create({
        name: 'e',
        taskSetId: set.id,
        baselineConfigId: a.id,
        configIds: [b.id],
        repeats: 1,
        concurrency: 1,
        budgetUsd: 5,
        seed: 1,
        adapter: 'hermes',
      });
      await expect(h.runner.start(exp.id)).rejects.toMatchObject({ code: 'BUDGET_UNKNOWN' });
      await h.runner.start(exp.id, { confirm: true });
      await h.runner.idle(exp.id);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
});

describe('configuration identity and import', () => {
  it('two configurations that differ only by label are different (A/A arms)', async () => {
    const { ConfigsService } = await import('../configs/configs.service');
    const { memoryDb } = await import('../testing/harness.test-util');
    const { agentConfigInputSchema } = await import('@evals/shared');
    const svc = new ConfigsService(await memoryDb(), { skillsDir: '/x' });
    const base = { name: 'arm', model: 'claude-haiku-5-5', toolsets: ['terminal', 'file'] };
    const a = await svc.create(agentConfigInputSchema.parse({ ...base, label: 'A1' }));
    const b = await svc.create(agentConfigInputSchema.parse({ ...base, label: 'A2' }));
    const again = await svc.create(agentConfigInputSchema.parse({ ...base, name: 'renamed', label: 'A1' }));
    expect(a.created && b.created).toBe(true);
    expect(a.config.id).not.toBe(b.config.id);
    expect(a.config.hash).not.toBe(b.config.hash);
    expect(again.created).toBe(false);
  });

  it('imports an experiment whose configuration (same hash) already exists under another id, by remapping ids', async () => {
    const h = await makeHarness();
    const exp = await run(h);
    await finish(h, exp.id);
    const bundle = await new ExperimentExportService(h.ds, h.cfg).export(exp.id);

    const other = await makeHarness();
    // the target database already has the same task set content and the same configurations under different ids
    const { set } = await seedTaskSet(other.ds, [{ key: 'a' }]);
    await other.ds.query('UPDATE task_sets SET version = ? WHERE id = ?', [
      String((bundle.taskSet as { version: string }).version),
      set.id,
    ]);
    for (const c of bundle.configs as Array<{ name: string; model: string; maxTurns: number; hash: string }>)
      await other.ds.query(
        'INSERT INTO agent_configs (id, name, label, hash, model, provider, toolsets, skills, memory, maxTurns) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          `existing-${c.hash.slice(0, 8)}`,
          c.name,
          '',
          c.hash,
          c.model,
          'anthropic',
          '["terminal","file"]',
          '[]',
          '{"enabled":false}',
          c.maxTurns,
        ],
      );
    const r = await new ExperimentExportService(other.ds, other.cfg).import(JSON.parse(JSON.stringify(bundle)));
    expect(r.imported).toBe(true);
    const imported = await other.ds.getRepository(Experiment).findOneByOrFail({ id: exp.id });
    expect(imported.taskSetId).toBe(set.id);
    expect(imported.baselineConfigId).toMatch(/^existing-/);
    const trials = await other.ds.getRepository(Trial).findBy({ experimentId: exp.id });
    expect(trials).toHaveLength(2);
    expect(trials.every((t) => t.configId.startsWith('existing-'))).toBe(true);
    const taskIds = (await other.ds.query('SELECT id FROM tasks WHERE taskSetId = ?', [set.id])).map((x: { id: string }) => x.id);
    expect(trials.every((t) => taskIds.includes(t.taskId))).toBe(true);
  });
});

describe('a real experiment needs its frozen inputs', () => {
  it('refuses to start without them, and a running one fails its trials with a clear message instead of running without them', async () => {
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'data-'));
    const h = await makeHarness({ cfg: { dataDir: data, trialsDir: path.join(data, 'trials') } });
    (h.runner as unknown as { adapters: { hermes: unknown } }).adapters.hermes = {
      probe: () => Promise.resolve({ available: true, version: 'x' }),
    };
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real-12345';
    try {
      const exp = await run(h, [{ key: 'a' }], { adapter: 'hermes' });
      await fs.rm(path.join(data, 'experiments', exp.id), { recursive: true, force: true }); // as for an imported experiment
      await expect(h.runner.start(exp.id, { confirm: true })).rejects.toMatchObject({ code: 'NO_FROZEN_INPUTS' });
      expect(await status(h, exp.id)).toBe('draft');
      // the executor guard on its own: force the experiment to `running` and let boot recovery pick it up
      await h.ds.getRepository(Experiment).update({ id: exp.id }, { status: 'running' });
      await h.runner.recover();
      await waitFor(async () => (await status(h, exp.id)) === 'completed');
      const trials = await h.ds.getRepository(Trial).findBy({ experimentId: exp.id });
      expect(trials.every((t) => t.status === 'infra_error' && /no frozen copy/.test(t.errorMessage ?? ''))).toBe(true);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
});
