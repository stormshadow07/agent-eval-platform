import type { StreamEvent } from '@evals/shared';
import type { AgentConfig, Task } from '../db/entities';

export const AGENT_ADAPTER = Symbol('AGENT_ADAPTER');

/** Everything an adapter needs for one attempt of one trial. */
export interface AttemptContext {
  trialId: string;
  experimentSeed: number;
  repeatIndex: number;
  /** 1-based. Infra retries get a higher attempt number. */
  attempt: number;
  task: Pick<Task, 'key' | 'category' | 'steps' | 'scorers' | 'maxTurns' | 'workspaceFixture'>;
  config: Pick<AgentConfig, 'hash' | 'model' | 'provider' | 'toolsets' | 'skills' | 'memory' | 'maxTurns'>;
  /** Per-trial directories (data/trials/<id>/...). The adapter creates and fills them. */
  trialDir: string;
  homeDir: string;
  workspaceDir: string;
  /** Absolute path of the task's workspace fixture directory, if the task has one. */
  fixtureDir: string | null;
  timeoutSec: number;
  /** Frozen copy of the skill packs this experiment uses. */
  skillsDir: string;
  /** The unix user (the concurrency slot's) that Hermes runs as, or null to run as the API's own user. */
  agentUser: { uid: number; gid: number } | null;
  /** Aborted on timeout or cancel. Adapters must stop promptly, but the runner does not rely on it. */
  signal: AbortSignal;
}

/**
 * A pluggable agent harness. The contract is the Hermes stream-json shape (docs/spike/FINDINGS.md):
 * `runStep` yields `system`, `text`, `tool_use`, `tool_result` events and ends with exactly one `result` event.
 * Throw for failures before or outside the stream (spawn failure); the runner treats a throw as an infrastructure error.
 */
export interface AgentAdapter {
  readonly name: 'mock' | 'hermes';
  /** Called once per attempt before the first step. */
  prepare?(ctx: AttemptContext): Promise<void>;
  runStep(ctx: AttemptContext, step: { index: number; prompt: string }): AsyncIterable<StreamEvent>;
  /** Called once per attempt, always, after the last step. May return captured stderr. */
  cleanup?(ctx: AttemptContext): Promise<{ stderr?: string } | void>;
  /** Agent harness version to record on the trial, or null when there is none (mock). */
  version(): Promise<string | null>;
}
