import type {
  AdapterName,
  AgentConfigInput,
  ApiErrorBody,
  ComparisonResponse,
  ExperimentInput,
  ExperimentStatus,
  HealthResponse,
  TrialCounts,
  TrialStatus,
} from '@evals/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(res.status, body?.error.code ?? 'HTTP_ERROR', body?.error.message ?? `HTTP ${res.status}`, body?.error.details);
  }
  return (await res.json()) as T;
}
const post = <T>(path: string, body: unknown = {}) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });
const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => Boolean(e[1])));
  const s = p.toString();
  return s ? '?' + s : '';
};

export interface ExperimentSummary {
  id: string;
  name: string;
  status: ExperimentStatus;
  statusNote: string | null;
  adapter: AdapterName;
  taskSetId: string;
  taskSetVersion: string;
  baselineConfigId: string;
  configIds: string[];
  repeats: number;
  concurrency: number;
  budgetUsd: number;
  seed: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  counts: TrialCounts;
}

export interface TaskSetRow {
  id: string;
  key: string;
  name: string;
  version: string;
  description: string;
  createdAt: string;
}
export interface TaskRow {
  id: string;
  key: string;
  category: string;
  steps: Array<{ prompt: string }>;
  scorers: Array<{ type: string; weight: number } & Record<string, unknown>>;
  passThreshold: number;
  timeoutSec: number;
  maxTurns: number;
  workspaceFixture: string | null;
}
export interface ConfigRow {
  id: string;
  name: string;
  hash: string;
  model: string;
  provider: string;
  toolsets: string[];
  skills: string[];
  memory: { enabled: boolean; seedMemoryMd?: string; seedUserMd?: string };
  maxTurns: number;
  createdAt: string;
}
export interface UsdRange {
  low: number | null;
  expected: number;
  high: number;
}
export interface Estimate {
  pendingTrials: number;
  budgetUsd: number;
  totalUsd: UsdRange | null;
  note: string;
  perConfig: Array<{ configId: string; model: string; trials: number; perTrialUsd: UsdRange | null; basis: string }>;
}
export interface TrialRow {
  id: string;
  experimentId: string;
  taskId: string;
  configId: string;
  repeatIndex: number;
  status: TrialStatus;
  attempt: number;
  score: number | null;
  passed: boolean | null;
  finalText: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  durationMs: number | null;
  toolCallCount: number | null;
  exitCode: number | null;
  errorKind: string | null;
  errorMessage: string | null;
  stderr: string | null;
  sessionId: string | null;
  adapter: string | null;
  hermesVersion: string | null;
  configSnapshot: Record<string, unknown> & { name?: string };
  startedAt: string | null;
  finishedAt: string | null;
}
export interface TrialDetail {
  trial: TrialRow;
  task: TaskRow | null;
  events: Array<{ seq: number; stepIndex: number; ts: number; type: string; payload: Record<string, unknown> }>;
  scoreResults: Array<{ id: number; scorerType: string; score: number; passed: boolean; reason: string; details: unknown }>;
}

type NewExperiment = Pick<ExperimentInput, 'name' | 'taskSetId' | 'baselineConfigId' | 'configIds'> & Partial<ExperimentInput>;

export const api = {
  health: () => request<HealthResponse>('/health'),
  experiments: () => request<ExperimentSummary[]>('/experiments'),
  experiment: (id: string) => request<ExperimentSummary>('/experiments/' + id),
  createExperiment: (body: NewExperiment) => post<ExperimentSummary>('/experiments', body),
  start: (id: string, confirm = false) => post<ExperimentSummary>('/experiments/' + id + '/start', { confirm }),
  cancel: (id: string) => post<ExperimentSummary>('/experiments/' + id + '/cancel'),
  resume: (id: string, budgetUsd?: number) =>
    post<ExperimentSummary>('/experiments/' + id + '/resume', budgetUsd === undefined ? {} : { budgetUsd }),
  estimate: (id: string) => request<Estimate>('/experiments/' + id + '/estimate'),
  comparison: (id: string, o: { category?: string; metric?: string; baseline?: string; categories?: '0' | '1' } = {}) =>
    request<ComparisonResponse>('/experiments/' + id + '/comparison' + qs(o)),
  skillUsage: (id: string) => request<Record<string, { scored: number; opened: number }>>('/experiments/' + id + '/skill-usage'),
  trials: (id: string, f: { taskId?: string; configId?: string; status?: string } = {}) =>
    request<TrialRow[]>('/experiments/' + id + '/trials' + qs(f)),
  trial: (id: string) => request<TrialDetail>('/trials/' + id),
  taskSets: () => request<TaskSetRow[]>('/task-sets'),
  taskSet: (id: string) => request<TaskSetRow & { tasks: TaskRow[] }>('/task-sets/' + id),
  syncTaskSets: () =>
    post<{ synced: Array<{ key: string; status: string; tasks: number }>; errors: Array<{ key: string; message: string }> }>(
      '/task-sets/sync',
    ),
  configs: () => request<ConfigRow[]>('/configs'),
  createConfig: (body: AgentConfigInput) => post<ConfigRow>('/configs', body),
};
