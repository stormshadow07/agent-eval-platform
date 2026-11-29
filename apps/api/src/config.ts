import * as path from 'path';
import type { AdapterName } from '@evals/shared';
import { DEFAULT_PRICES, ModelPrice } from './pricing';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  port: number;
  repoRoot: string;
  dataDir: string;
  dbPath: string;
  taskSetsDir: string;
  skillsDir: string;
  /** Committed experiment exports (JSON), imported on first boot when the database has no experiments. */
  experimentsDir: string;
  /** Default adapter for experiments that do not choose one. */
  adapter: AdapterName;
  hermesBin: string;
  /** Each concurrency slot runs Hermes as its own unix user (uidBase + slot). Null (host mode): the API's own user. */
  agentSlots: { uidBase: number; count: number } | null;
  /** Where trial directories live. Not under the data directory, so the agents can reach their own trial without reaching the database. */
  trialsDir: string;
  /** Shared secret required in the X-Api-Token header of every request. Null: no check (host development only). */
  apiToken: string | null;
  /** Seconds a step may take to produce its first model output (start-up included). Not counted in the task timeout. */
  startupAllowanceSec: number;
  /** Attempts per trial over its whole life, across resumes. */
  maxTotalAttempts: number;
  keepTrialDirs: boolean;
  scoringTimeoutSec: number;
  /** Seconds subtracted from a task's timeout to get Hermes's own `--run-budget`, so Hermes stops before we kill it. */
  runBudgetMarginSec: number;
  prices: Record<string, ModelPrice>;
  judge: { model: string; sendTemperature: boolean };
  /** Infra errors are retried this many times (PLAN section 5: twice), with exponential backoff. */
  infraRetries: number;
  retryBackoffMs: number;
  mock: { latencyMs: number; infraRate: number; hangRate: number; budgetRate: number };
}

const num = (v: string | undefined, d: number): number => {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Invalid numeric env value: ${v}`);
  return n;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const repoRoot = path.resolve(env.REPO_ROOT ?? path.join(__dirname, '..', '..', '..'));
  const dataDir = path.resolve(env.DATA_DIR ?? path.join(repoRoot, 'data'));
  const adapter = env.ADAPTER ?? 'mock';
  if (adapter !== 'mock' && adapter !== 'hermes') throw new Error(`ADAPTER must be "mock" or "hermes", got "${adapter}"`);
  return {
    port: num(env.PORT, 3000),
    repoRoot,
    dataDir,
    dbPath: env.DATABASE_PATH ?? path.join(dataDir, 'evals.sqlite'),
    taskSetsDir: path.resolve(env.TASK_SETS_DIR ?? path.join(repoRoot, 'task-sets')),
    skillsDir: path.resolve(env.SKILLS_DIR ?? path.join(repoRoot, 'skills')),
    experimentsDir: path.resolve(env.EXPERIMENTS_DIR ?? path.join(repoRoot, 'experiments')),
    adapter,
    hermesBin: env.HERMES_BIN ?? 'hermes',
    agentSlots: env.AGENT_UID_BASE ? { uidBase: num(env.AGENT_UID_BASE, 10001), count: num(env.AGENT_SLOTS, 8) } : null,
    trialsDir: path.resolve(env.TRIALS_DIR ?? path.join(dataDir, 'trials')),
    apiToken: env.API_TOKEN || null,
    startupAllowanceSec: num(env.STARTUP_ALLOWANCE_SEC, 90),
    maxTotalAttempts: num(env.MAX_TOTAL_ATTEMPTS, 6),
    keepTrialDirs: env.KEEP_TRIAL_DIRS === '1',
    scoringTimeoutSec: num(env.SCORING_TIMEOUT_SEC, 120),
    runBudgetMarginSec: num(env.RUN_BUDGET_MARGIN_SEC, 10),
    prices: DEFAULT_PRICES,
    // Pinned judge model for llm_judge scorers (a model id, not an alias). Same unverified-price caveat as pricing.ts.
    judge: { model: env.JUDGE_MODEL ?? 'claude-haiku-4-5', sendTemperature: env.JUDGE_SEND_TEMPERATURE !== '0' },
    infraRetries: num(env.INFRA_RETRIES, 2),
    retryBackoffMs: num(env.RETRY_BACKOFF_MS, 2000),
    mock: {
      latencyMs: num(env.MOCK_LATENCY_MS, 300),
      infraRate: num(env.MOCK_INFRA_RATE, 0),
      hangRate: num(env.MOCK_HANG_RATE, 0),
      budgetRate: num(env.MOCK_BUDGET_RATE, 0),
    },
  };
}
