import { promises as fs } from 'fs';
import * as path from 'path';
import type { DataSource } from 'typeorm';
import type { ErrorKind, ResultEvent, StreamEvent } from '@evals/shared';
import type { AppConfig } from '../config';
import { ModelPrice, computeCost } from '../pricing';
import { ABORTED, raceAbort, sleep } from '../common/async';
import { insertAll } from '../common/db';
import { Scrubber } from '../common/scrub';
import { Experiment, ScoreResult, Task, Trial, TrialEvent } from '../db/entities';
import { InfraScoringError, ScoredResult, ScoringService } from '../scoring/scoring';
import type { AgentAdapter, AttemptContext } from './adapter';
import type { AdapterRegistry } from './adapter-registry';
import { isProviderOrTransportFailure } from './classify';

interface Totals {
  finalText: string;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheWrite: number;
  /** Cost of llm_judge calls made while scoring (USD), when the judge model has a price. */
  judgeUsd: number;
  sessionId: string | null;
  durationMs: number;
  toolCallCount: number;
  exitCode: number | null;
  stderr: string | null;
}

/**
 * How one attempt ended. `infra` is retried and, if it keeps failing, excluded from statistics.
 * Everything else is final: `scored` includes agent failures, which score 0 (PLAN section 5).
 * `interrupted`: the API is shutting down; the trial is left `running` so boot recovery runs it again.
 */
type Outcome =
  | ({ kind: 'interrupted' } & Totals)
  | ({ kind: 'cancelled' } & Totals)
  | ({ kind: 'infra'; errorKind: ErrorKind; message: string } & Totals)
  | ({
      kind: 'scored';
      score: number;
      passed: boolean;
      errorKind: ErrorKind | null;
      message: string | null;
      results: ScoredResult[];
    } & Totals);

const kindOf = (r: ResultEvent): ErrorKind => (r.exit_code === 1 && !r.error ? 'turn_budget' : 'agent_error');

export interface ExecuteOptions {
  /** Aborted by the user (cancel). */
  cancel: AbortSignal;
  /** Aborted when the process is shutting down. Nothing is persisted then: the trial stays `running`. */
  shutdown: AbortSignal;
  /** Concurrency slot: in Docker each slot is its own unix user. */
  slot: number | null;
}

/** Runs one trial through the adapter: attempts, retries, timeouts, event storage, scoring. */
export class TrialExecutor {
  readonly scrubber: Scrubber;

  constructor(
    private readonly ds: DataSource,
    private readonly cfg: AppConfig,
    private readonly adapters: Pick<AdapterRegistry, 'get'>,
    private readonly scoring: ScoringService,
  ) {
    this.scrubber = new Scrubber(process.env, () => [cfg.apiToken]);
  }

  /** `trial.attempt` and `totalAttempts` are already incremented by the claim that moved the trial to `running`. */
  async execute(trial: Trial, exp: Experiment, opts: ExecuteOptions): Promise<void> {
    const adapter = this.adapters.get(exp.adapter);
    const task = await this.ds.getRepository(Task).findOneByOrFail({ id: trial.taskId });
    const frozen = path.join(this.cfg.dataDir, 'experiments', exp.id);
    // Every trial runs from the experiment's frozen copy, so editing task-sets/ or skills/ later cannot change a run.
    const frozenFixture = task.workspaceFixture ? path.join(frozen, 'fixtures', task.taskSetId, task.workspaceFixture) : null;
    const hasFrozen = await fs.stat(frozen).then(
      () => true,
      () => false,
    );
    // A real (hermes) experiment must run from its frozen copy: never without its fixture, never from the live skill directories.
    if (!hasFrozen && exp.adapter === 'hermes')
      throw new Error(
        `Experiment ${exp.id} has no frozen copy of its fixtures and skill packs (${frozen} is missing). Recreate the experiment; it will not run from live directories.`,
      );
    const fixtureDir = hasFrozen ? frozenFixture : null;
    const skillsDir = hasFrozen ? path.join(frozen, 'skills') : this.cfg.skillsDir;
    const config = trial.configSnapshot as unknown as AttemptContext['config'];
    const agentUser =
      opts.slot !== null && this.cfg.agentSlots
        ? { uid: this.cfg.agentSlots.uidBase + opts.slot, gid: this.cfg.agentSlots.uidBase + opts.slot }
        : null;
    const maxAttempts = 1 + this.cfg.infraRetries;
    let attempt = trial.attempt;
    let outcome: Outcome;
    const acc = { tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0, judgeUsd: 0, durationMs: 0 };
    for (;;) {
      outcome = await this.runAttempt(adapter, trial, exp, task, config, { fixtureDir, skillsDir, agentUser }, attempt, opts);
      // Usage is accumulated over every attempt, including the ones that failed or timed out, whenever it was reported.
      for (const k of Object.keys(acc) as Array<keyof typeof acc>) acc[k] += outcome[k];
      // A judge failure is not worth re-running a (possibly paid) agent trial for; `resume` re-queues it.
      if (
        outcome.kind !== 'infra' ||
        outcome.errorKind === 'infra_judge' ||
        attempt >= maxAttempts ||
        opts.cancel.aborted ||
        opts.shutdown.aborted
      )
        break;
      // ponytail: the slot is held while backing off. Free it (not-before column) if backoffs get long.
      await sleep(this.cfg.retryBackoffMs * 2 ** (attempt - 1), AbortSignal.any([opts.cancel, opts.shutdown]));
      if (opts.shutdown.aborted) return;
      if (opts.cancel.aborted) {
        outcome = { ...outcome, kind: 'cancelled' } as Outcome;
        break;
      }
      attempt++;
      await this.ds
        .getRepository(Trial)
        .update({ id: trial.id }, { attempt, totalAttempts: () => '"totalAttempts" + 1', startedAt: new Date() });
    }
    if (outcome.kind === 'interrupted') return; // leave the trial `running`
    Object.assign(outcome, acc);
    await this.persist(adapter, trial, outcome);
    if (!this.cfg.keepTrialDirs)
      await fs.rm(path.join(this.cfg.trialsDir, trial.id), { recursive: true, force: true }).catch(() => undefined);
  }

  private async runAttempt(
    adapter: AgentAdapter,
    trial: Trial,
    exp: Experiment,
    task: Task,
    config: AttemptContext['config'],
    dirs: { fixtureDir: string | null; skillsDir: string; agentUser: AttemptContext['agentUser'] },
    attempt: number,
    opts: ExecuteOptions,
  ): Promise<Outcome> {
    await this.ds.getRepository(TrialEvent).delete({ trialId: trial.id });
    await this.ds.getRepository(ScoreResult).delete({ trialId: trial.id });

    // Two clocks. The start-up allowance covers Hermes's own start-up until a step produces model output (it varies a lot under
    // concurrency); the task timeout starts at the first model output, so slow start-up is never held against the agent.
    const startup = new AbortController();
    const taskTimeout = new AbortController();
    let startupTimer: NodeJS.Timeout | undefined;
    let taskTimer: NodeJS.Timeout | undefined;
    const armStartup = () => {
      clearTimeout(startupTimer);
      startupTimer = setTimeout(() => startup.abort(), this.cfg.startupAllowanceSec * 1000);
    };
    const modelOutput = () => {
      clearTimeout(startupTimer);
      taskTimer ??= setTimeout(() => taskTimeout.abort(), task.timeoutSec * 1000);
    };
    const signal = AbortSignal.any([opts.cancel, opts.shutdown, startup.signal, taskTimeout.signal]);
    const trialDir = path.join(this.cfg.trialsDir, trial.id);
    const ctx: AttemptContext = {
      trialId: trial.id,
      experimentSeed: exp.seed,
      repeatIndex: trial.repeatIndex,
      attempt,
      task,
      config,
      trialDir,
      fixtureDir: dirs.fixtureDir,
      skillsDir: dirs.skillsDir,
      agentUser: dirs.agentUser,
      timeoutSec: task.timeoutSec,
      homeDir: path.join(trialDir, 'home'),
      workspaceDir: path.join(trialDir, 'workspace'),
      signal,
    };

    const t: Totals = {
      finalText: '',
      tokensIn: 0,
      tokensOut: 0,
      cacheRead: 0,
      cacheWrite: 0,
      judgeUsd: 0,
      sessionId: null,
      durationMs: 0,
      toolCallCount: 0,
      exitCode: null,
      stderr: null,
    };
    const stored: Array<{ type: string; stepIndex: number; payload: Record<string, unknown> }> = [];
    let seq = 0;
    const store = async (stepIndex: number, type: string, rawPayload: Record<string, unknown>, ts: number) => {
      const payload = this.scrubber.json(rawPayload); // secrets never reach the database, the stream or an export
      await insertAll(this.ds.manager, TrialEvent, [{ trialId: trial.id, seq: seq++, stepIndex, ts, type, payload }]);
      stored.push({ type, stepIndex, payload });
    };
    // A real run streams dozens of tiny `text` deltas. They are stored as ONE `text` event per run of consecutive
    // deltas (timestamp of the first), which keeps the trace readable. Any other event, or the end of a step, flushes.
    let pendingText = null as { stepIndex: number; ts: number; text: string } | null;
    const flushText = async () => {
      if (!pendingText) return;
      const p = pendingText;
      pendingText = null;
      await store(p.stepIndex, 'text', { text: p.text }, p.ts);
    };

    const started = Date.now();
    let sawOutput = false;
    let last: ResultEvent | null = null;
    let streamEnded = false;
    let thrown: Error | null = null;
    try {
      await adapter.prepare?.(ctx);
      for (const [i, step] of task.steps.entries()) {
        await store(i, 'prompt', { text: step.prompt }, Date.now());
        armStartup();
        const it = adapter.runStep(ctx, { index: i, prompt: step.prompt })[Symbol.asyncIterator]();
        last = null;
        for (;;) {
          const next = await raceAbort(it.next(), signal);
          if (next === ABORTED) {
            void Promise.resolve(it.return?.()).catch(() => undefined);
            break;
          }
          if (next.done) break;
          const e: StreamEvent = next.value;
          if (e.type !== 'system') modelOutput();
          if (e.type === 'text') {
            pendingText = pendingText
              ? { ...pendingText, text: pendingText.text + e.text }
              : { stepIndex: i, ts: e.timestamp, text: e.text };
          } else {
            await flushText();
            const { type, timestamp, ...rest } = e;
            await store(i, type, rest, timestamp);
          }
          if (e.type === 'text' || e.type === 'tool_use') sawOutput = true;
          if (e.type === 'tool_use') t.toolCallCount++;
          if (e.type === 'result') last = e;
        }
        await flushText();
        if (signal.aborted) break;
        if (!last) {
          streamEnded = true;
          break;
        }
        t.tokensIn += last.tokens.input;
        t.tokensOut += last.tokens.output;
        t.cacheRead += last.tokens.cache_read;
        t.cacheWrite += last.tokens.cache_write;
        t.sessionId = last.session_id || t.sessionId;
        t.finalText = last.text;
        t.exitCode = last.exit_code;
        if (last.exit_code !== 0) break;
      }
    } catch (e) {
      thrown = e instanceof Error ? e : new Error(String(e));
    } finally {
      clearTimeout(startupTimer);
      clearTimeout(taskTimer);
      await flushText().catch(() => undefined);
      const cleanup = await Promise.resolve(adapter.cleanup?.(ctx)).catch(() => undefined);
      t.stderr = cleanup?.stderr ?? null;
      t.durationMs = Date.now() - started;
    }

    // Classification, in order of precedence (PLAN section 5 and FINDINGS: zero tokens means infrastructure).
    if (opts.shutdown.aborted) return { kind: 'interrupted', ...t };
    if (opts.cancel.aborted) return { kind: 'cancelled', ...t };
    if (thrown) return { kind: 'infra', errorKind: 'infra_spawn', message: `Adapter failed: ${thrown.message}`, ...t };
    const agentFail = (errorKind: ErrorKind, message: string): Outcome => ({
      kind: 'scored',
      score: 0,
      passed: false,
      errorKind,
      message,
      results: [{ scorerType: 'runner', score: 0, passed: false, reason: `${message}; scored 0.` }],
      ...t,
    });
    if (startup.signal.aborted)
      return {
        kind: 'infra',
        errorKind: 'infra_timeout',
        message: `No model output within the ${this.cfg.startupAllowanceSec}s start-up allowance`,
        ...t,
      };
    if (taskTimeout.signal.aborted) return agentFail('timeout', `Timed out ${task.timeoutSec}s after the first model output`);
    if (streamEnded || !last)
      return sawOutput
        ? agentFail('agent_error', 'Agent stream ended without a result event')
        : { kind: 'infra', errorKind: 'infra_spawn', message: 'Agent stream ended without any output', ...t };
    if (last.exit_code !== 0) {
      if (last.tokens.total === 0)
        return { kind: 'infra', errorKind: 'infra_no_tokens', message: last.error ?? `Exit code ${last.exit_code} with zero tokens`, ...t };
      // Tokens were used, but the error text says the provider or the connection failed: not the agent's fault.
      if (isProviderOrTransportFailure(last.error))
        return { kind: 'infra', errorKind: 'infra_provider', message: last.error ?? 'provider or transport failure', ...t };
      return agentFail(
        kindOf(last),
        last.error ?? (kindOf(last) === 'turn_budget' ? 'Ran out of turns' : `Agent exited with code ${last.exit_code}`),
      );
    }

    // The agent has a shell: put the task's check files back from the frozen fixture before anything is run against them.
    if (dirs.fixtureDir) {
      for (const f of task.checkFiles ?? []) {
        const target = path.resolve(ctx.workspaceDir, f);
        if (!target.startsWith(path.resolve(ctx.workspaceDir) + path.sep)) continue;
        await fs.rm(target, { recursive: true, force: true });
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(path.join(dirs.fixtureDir, f), target);
        await fs.chmod(target, 0o644);
      }
    }

    let scored;
    try {
      scored = await this.scoring.scoreTrial(task, {
        task: { key: task.key, prompts: task.steps.map((x) => x.prompt), passThreshold: task.passThreshold },
        finalText: t.finalText,
        workspaceDir: ctx.workspaceDir,
        events: stored,
        runAs: dirs.agentUser,
      });
    } catch (e) {
      if (e instanceof InfraScoringError) return { kind: 'infra', errorKind: 'infra_judge', message: e.message, ...t };
      throw e;
    }
    for (const r of scored.results) {
      const d = r.details as { model?: string; usage?: { input: number; output: number } | null } | undefined;
      const price = d?.model ? this.cfg.prices[d.model] : undefined;
      if (r.scorerType === 'llm_judge' && d?.usage && price)
        t.judgeUsd += computeCost({ input: d.usage.input, output: d.usage.output, cacheRead: 0, cacheWrite: 0 }, price) ?? 0;
    }
    return {
      kind: 'scored',
      score: scored.score,
      passed: scored.passed,
      errorKind: scored.passed ? null : 'wrong_answer',
      message: null,
      results: scored.results,
      ...t,
    };
  }

  private async persist(adapter: AgentAdapter, trial: Trial, o: Outcome): Promise<void> {
    const trialId = trial.id;
    const version = await adapter.version();
    const pricing = (trial.configSnapshot.pricing ?? null) as ModelPrice | null;
    const agentCost = computeCost({ input: o.tokensIn, output: o.tokensOut, cacheRead: o.cacheRead, cacheWrite: o.cacheWrite }, pricing);
    const s = (x: string | null) => (x === null ? null : this.scrubber.text(x));
    const common = {
      finalText: s(o.finalText),
      tokensIn: o.tokensIn,
      tokensOut: o.tokensOut,
      cacheReadTokens: o.cacheRead,
      cacheWriteTokens: o.cacheWrite,
      sessionId: o.sessionId,
      // agent usage over all attempts and steps, plus the judge calls; null only when the model has no price and no judge cost
      costUsd: agentCost === null && o.judgeUsd === 0 ? null : (agentCost ?? 0) + o.judgeUsd,
      durationMs: o.durationMs,
      toolCallCount: o.toolCallCount,
      exitCode: o.exitCode,
      stderr: s(o.stderr),
      adapter: adapter.name,
      hermesVersion: version,
      finishedAt: new Date(),
    };
    // No transaction (single shared connection, see common/db.ts). The trial row is written LAST: a crash before
    // that leaves it `running`, boot recovery re-runs it, and the new attempt deletes any stray score results.
    const m = this.ds.manager;
    if (o.kind === 'scored') {
      await insertAll(
        m,
        ScoreResult,
        o.results.map((r) => ({
          trialId,
          scorerType: r.scorerType,
          score: r.score,
          passed: r.passed,
          reason: this.scrubber.text(r.reason),
          details: this.scrubber.json(r.details ?? null),
        })),
      );
      await m.update(
        Trial,
        { id: trialId },
        { ...common, status: 'scored', score: o.score, passed: o.passed, errorKind: o.errorKind, errorMessage: s(o.message) },
      );
    } else if (o.kind === 'infra') {
      await m.update(
        Trial,
        { id: trialId },
        { ...common, status: 'infra_error', score: null, passed: null, errorKind: o.errorKind, errorMessage: s(o.message) },
      );
    } else {
      await m.update(
        Trial,
        { id: trialId },
        { ...common, status: 'cancelled', score: null, passed: null, errorKind: null, errorMessage: null },
      );
    }
  }
}
