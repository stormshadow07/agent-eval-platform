import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { AdapterName, ErrorKind, ExperimentStatus, ScorerSpec, TrialStatus } from '@evals/shared';

@Entity('task_sets')
@Unique(['key', 'version'])
export class TaskSet {
  @PrimaryColumn('varchar') id: string;
  /** Directory name under task-sets/. Several versions (content hashes) can share a key. */
  @Column('varchar') key: string;
  @Column('varchar') name: string;
  /** sha256 of tasks.yaml plus fixture files. */
  @Column('varchar') version: string;
  @Column('text') description: string;
  @CreateDateColumn() createdAt: Date;
}

@Entity('tasks')
@Unique(['taskSetId', 'key'])
export class Task {
  @PrimaryColumn('varchar') id: string;
  @Column('varchar') taskSetId: string;
  @ManyToOne(() => TaskSet, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'taskSetId' })
  taskSet?: TaskSet;
  @Column('varchar') key: string;
  @Column('varchar') category: string;
  @Column('simple-json') steps: Array<{ prompt: string }>;
  @Column('varchar', { nullable: true }) workspaceFixture: string | null;
  @Column('simple-json') scorers: ScorerSpec[];
  @Column('simple-json', { default: '[]' }) checkFiles: string[];
  @Column('real') passThreshold: number;
  @Column('real') timeoutSec: number;
  @Column('integer') maxTurns: number;
}

@Entity('agent_configs')
export class AgentConfig {
  @PrimaryColumn('varchar') id: string;
  @Column('varchar') name: string;
  @Column('varchar', { default: '' }) label: string;
  /** Content hash of everything except the name. Immutable: an edit is a new row. */
  @Column('varchar', { unique: true }) hash: string;
  @Column('varchar') model: string;
  @Column('varchar') provider: string;
  @Column('simple-json') toolsets: string[];
  @Column('simple-json') skills: string[];
  @Column('simple-json') memory: { enabled: boolean; seedMemoryMd?: string; seedUserMd?: string };
  @Column('integer') maxTurns: number;
  @CreateDateColumn() createdAt: Date;
}

@Entity('experiments')
export class Experiment {
  @PrimaryColumn('varchar') id: string;
  @Column('varchar') name: string;
  @Column('varchar') taskSetId: string;
  @ManyToOne(() => TaskSet)
  @JoinColumn({ name: 'taskSetId' })
  taskSet?: TaskSet;
  @Column('varchar') taskSetVersion: string;
  @Column('varchar') baselineConfigId: string;
  /** Configurations compared against the baseline (the baseline is not repeated here). */
  @Column('simple-json') configIds: string[];
  @Column('integer') repeats: number;
  @Column('integer') concurrency: number;
  @Column('real') budgetUsd: number;
  @Column('integer') seed: number;
  @Column('varchar', { default: 'mock' }) adapter: AdapterName;
  @Column('varchar') @Index() status: ExperimentStatus;
  /** Why the experiment is paused (budget), if it is. */
  @Column('text', { nullable: true }) statusNote: string | null;
  @CreateDateColumn() createdAt: Date;
  @Column('datetime', { nullable: true }) startedAt: Date | null;
  @Column('datetime', { nullable: true }) finishedAt: Date | null;
}

@Entity('trials')
@Unique(['experimentId', 'taskId', 'configId', 'repeatIndex'])
@Index(['experimentId', 'status'])
export class Trial {
  @PrimaryColumn('varchar') id: string;
  @Column('varchar') experimentId: string;
  @ManyToOne(() => Experiment, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'experimentId' })
  experiment?: Experiment;
  @Column('varchar') taskId: string;
  @Column('varchar') configId: string;
  @Column('integer') repeatIndex: number;
  /** Position in the run order (repeat-major, so partial results stay balanced across configurations). */
  @Column('integer') ord: number;
  @Column('varchar') status: TrialStatus;
  /** Number of attempts started so far, including one cut short by a crash. */
  @Column('integer', { default: 0 }) attempt: number;
  /** Attempts started over the whole life of the trial, across resumes. Capped so resume cannot loop forever. */
  @Column('integer', { default: 0 }) totalAttempts: number;
  @Column('real', { nullable: true }) score: number | null;
  @Column('boolean', { nullable: true }) passed: boolean | null;
  @Column('text', { nullable: true }) finalText: string | null;
  @Column('integer', { nullable: true }) tokensIn: number | null;
  @Column('integer', { nullable: true }) tokensOut: number | null;
  @Column('integer', { nullable: true }) cacheReadTokens: number | null;
  @Column('integer', { nullable: true }) cacheWriteTokens: number | null;
  /** From tokens and the price snapshot in `configSnapshot.pricing`. Null when the model had no price entry: never a guess. */
  @Column('real', { nullable: true }) costUsd: number | null;
  @Column('integer', { nullable: true }) durationMs: number | null;
  @Column('integer', { nullable: true }) toolCallCount: number | null;
  @Column('integer', { nullable: true }) exitCode: number | null;
  @Column('varchar', { nullable: true }) errorKind: ErrorKind | null;
  @Column('text', { nullable: true }) errorMessage: string | null;
  @Column('text', { nullable: true }) stderr: string | null;
  /** Hermes session id of the last step (from the result event). */
  @Column('varchar', { nullable: true }) sessionId: string | null;
  @Column('simple-json') configSnapshot: Record<string, unknown>;
  @Column('varchar', { nullable: true }) adapter: string | null;
  @Column('varchar', { nullable: true }) hermesVersion: string | null;
  @Column('datetime', { nullable: true }) startedAt: Date | null;
  @Column('datetime', { nullable: true }) finishedAt: Date | null;
}

@Entity('trial_events')
@Unique(['trialId', 'seq'])
export class TrialEvent {
  @PrimaryGeneratedColumn() id: number;
  @Column('varchar') trialId: string;
  @ManyToOne(() => Trial, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'trialId' })
  trial?: Trial;
  @Column('integer') seq: number;
  @Column('integer') stepIndex: number;
  /** Epoch milliseconds from the stream-json `timestamp`. */
  @Column('integer') ts: number;
  @Column('varchar') type: string;
  @Column('simple-json') payload: Record<string, unknown>;
}

@Entity('score_results')
export class ScoreResult {
  @PrimaryGeneratedColumn() id: number;
  @Column('varchar') @Index() trialId: string;
  @ManyToOne(() => Trial, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'trialId' })
  trial?: Trial;
  @Column('varchar') scorerType: string;
  @Column('real') score: number;
  @Column('boolean') passed: boolean;
  @Column('text') reason: string;
  @Column('simple-json', { nullable: true }) details: unknown;
}

export const ENTITIES = [TaskSet, Task, AgentConfig, Experiment, Trial, TrialEvent, ScoreResult];
