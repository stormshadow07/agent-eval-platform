import 'reflect-metadata';
import { randomUUID } from 'crypto';
import type { ScorerSpec } from '@evals/shared';
import { DataSource } from 'typeorm';
import { loadConfig, AppConfig } from '../config';
import { dataSourceOptions } from '../db/data-source';
import { AgentConfig, Task, TaskSet } from '../db/entities';
import { ExperimentsService } from '../experiments/experiments.service';
import { AgentAdapter } from '../runner/adapter';
import { AdapterRegistry } from '../runner/adapter-registry';
import { EstimateService } from '../runner/estimate.service';
import { MockAdapter } from '../runner/mock.adapter';
import { ProgressBus } from '../runner/progress-bus';
import { RunnerService } from '../runner/runner.service';
import { JudgeProvider } from '../scoring/judge.provider';
import { buildScoringService } from '../scoring/scoring.module';
import { configHash } from '../configs/configs.service';

export const testConfig = (o: Partial<AppConfig> = {}): AppConfig => ({
  ...loadConfig({}),
  dataDir: '/tmp/evals-test-data',
  dbPath: ':memory:',
  retryBackoffMs: 0,
  infraRetries: 2,
  mock: { latencyMs: 0, infraRate: 0, hangRate: 0, budgetRate: 0 },
  startupAllowanceSec: 1,
  keepTrialDirs: false,
  trialsDir: '/tmp/evals-test-data/trials',
  agentSlots: null,
  apiToken: null,
  ...o,
});

export async function memoryDb(): Promise<DataSource> {
  const ds = new DataSource(dataSourceOptions(':memory:'));
  await ds.initialize();
  await ds.runMigrations();
  return ds;
}

export interface TaskDef {
  key: string;
  prompts?: string[];
  category?: string;
  timeoutSec?: number;
  expected?: string;
  scorers?: ScorerSpec[];
  workspaceFixture?: string;
  checkFiles?: string[];
}

export async function seedTaskSet(ds: DataSource, tasks: TaskDef[]): Promise<{ set: TaskSet; tasks: Task[] }> {
  const set = await ds.getRepository(TaskSet).save({ id: randomUUID(), key: 'test', name: 'Test', version: randomUUID(), description: '' });
  const rows = await ds.getRepository(Task).save(
    tasks.map((t) => ({
      id: randomUUID(),
      taskSetId: set.id,
      key: t.key,
      category: t.category ?? 'reasoning',
      steps: (t.prompts ?? [`do ${t.key} [mock:pass]`]).map((prompt) => ({ prompt })),
      workspaceFixture: t.workspaceFixture ?? null,
      checkFiles: t.checkFiles ?? [],
      scorers: t.scorers ?? [
        {
          type: 'contains' as const,
          expected: t.expected ?? 'ok',
          normalize: { caseSensitive: false, collapseWhitespace: true, numbers: false },
          weight: 1,
        },
      ],
      passThreshold: 1,
      timeoutSec: t.timeoutSec ?? 5,
      maxTurns: 10,
    })),
  );
  return { set, tasks: rows };
}

export async function seedConfig(ds: DataSource, name: string, extra: Partial<AgentConfig> = {}): Promise<AgentConfig> {
  const base = {
    label: '',
    model: 'claude-haiku-4-5',
    provider: 'anthropic',
    toolsets: ['terminal', 'file'],
    skills: [] as string[],
    memory: { enabled: false },
    maxTurns: 10,
    ...extra,
  };
  return ds.getRepository(AgentConfig).save({ id: randomUUID(), name, hash: configHash({ ...base }), ...base });
}

export interface Harness {
  ds: DataSource;
  runner: RunnerService;
  experiments: ExperimentsService;
  cfg: AppConfig;
  adapter: AgentAdapter;
}

export async function makeHarness(
  opts: { cfg?: Partial<AppConfig>; adapter?: (cfg: AppConfig) => AgentAdapter; ds?: DataSource; judge?: JudgeProvider } = {},
): Promise<Harness> {
  const cfg = testConfig(opts.cfg);
  const ds = opts.ds ?? (await memoryDb());
  const adapter = opts.adapter ? opts.adapter(cfg) : new MockAdapter(cfg.mock);
  const registry = {
    get: () => adapter,
    hermes: { probe: () => Promise.resolve({ available: false, version: null, error: 'not available in tests' }) },
  } as unknown as AdapterRegistry;
  const judge: JudgeProvider = opts.judge ?? { complete: () => Promise.reject(new Error('no judge in this test')) };
  const runner = new RunnerService(ds, cfg, registry, buildScoringService(cfg, judge), new ProgressBus(), new EstimateService(ds));
  return { ds, runner, experiments: new ExperimentsService(ds, runner, cfg), cfg, adapter };
}

export async function waitFor(fn: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
