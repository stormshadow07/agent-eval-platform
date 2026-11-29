import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { DataSource, In } from 'typeorm';
import { HttpStatus } from '@nestjs/common';
import type { ProgressSnapshot, TrialCounts } from '@evals/shared';
import { TRIAL_STATUSES } from '@evals/shared';
import { APP_CONFIG, AppConfig } from '../config';
import { AppError, notFound } from '../common/errors';
import { AgentConfig, Experiment, Trial } from '../db/entities';
import { ScoringService } from '../scoring/scoring';
import { AdapterRegistry } from './adapter-registry';
import { EstimateService } from './estimate.service';
import { providerKeyEnv } from './hermes.adapter';
import { ProgressBus } from './progress-bus';
import { SlotPool } from './slot-pool';
import { TrialExecutor } from './trial-executor';

interface ExperimentState {
  controller: AbortController;
  inflight: Set<Promise<void>>;
  pumping: boolean;
  again: boolean;
}

/**
 * The in-process queue. The queue itself is the `trials` table: `pending` rows are the backlog, `running` rows are
 * in flight. Nothing is held only in memory, so a restart resumes where it stopped (see `recover`).
 */
@Injectable()
export class RunnerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Runner');
  private readonly states = new Map<string, ExperimentState>();
  private readonly executor: TrialExecutor;
  private shuttingDown = false;
  private readonly shutdown = new AbortController();
  /** Concurrency slots shared by all experiments. In Docker each slot is a separate unix user. */
  private readonly slots: SlotPool;

  constructor(
    private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly adapters: AdapterRegistry,
    scoring: ScoringService,
    private readonly bus: ProgressBus,
    private readonly estimates: EstimateService,
  ) {
    this.executor = new TrialExecutor(ds, cfg, adapters, scoring);
    this.slots = new SlotPool(cfg.agentSlots?.count ?? 8);
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.recover();
  }

  onApplicationShutdown(): void {
    // Do not touch the database here: running trials stay `running` and are recovered on the next boot.
    // In-flight trials are told to stop WITHOUT being recorded as cancelled: they stay `running` and recover() re-runs them.
    this.shuttingDown = true;
    this.shutdown.abort();
  }

  /**
   * Boot recovery. Trials left `running` by a crash go back to `pending`, unless the interrupted attempt was their
   * last allowed one (then a crash-looping trial would never end), in which case they become `infra_error`.
   * Then every experiment still marked `running` is resumed.
   */
  async recover(): Promise<void> {
    const maxAttempts = 1 + this.cfg.infraRetries;
    const trials = this.ds.getRepository(Trial);
    const stuck = await trials.findBy({ status: 'running' });
    for (const t of stuck) {
      if (t.attempt >= maxAttempts)
        await trials.update(
          { id: t.id },
          {
            status: 'infra_error',
            errorKind: 'infra_spawn',
            errorMessage: 'API restarted during the final attempt',
            finishedAt: new Date(),
          },
        );
      else await trials.update({ id: t.id }, { status: 'pending', startedAt: null });
    }
    if (stuck.length) this.log.warn(`Recovered ${stuck.length} trial(s) left running by a previous process`);
    for (const e of await this.ds.getRepository(Experiment).findBy({ status: 'running' })) this.kick(e.id);
  }

  async start(id: string, opts: { confirm?: boolean } = {}): Promise<Experiment> {
    const exp = await this.get(id);
    if (exp.status !== 'draft')
      throw new AppError(HttpStatus.CONFLICT, 'CONFLICT', `Experiment is ${exp.status}; only a draft can be started`);
    await this.checkReady(exp);
    // Budget guard (PLAN section 5): refuse to start past budgetUsd without confirmation.
    // The guard fails closed: a model without a price cannot run under a budget at all (its cost cannot be limited), and an
    // unknown estimate needs an explicit confirmation.
    const est = await this.estimates.estimate(id);
    if (exp.adapter === 'hermes') {
      const unpriced = [...new Set(est.perConfig.map((c) => c.model))].filter((m) => !this.cfg.prices[m]);
      if (unpriced.length)
        throw new AppError(
          HttpStatus.CONFLICT,
          'UNPRICED_MODEL',
          `No price is known for ${unpriced.join(', ')}, so its cost cannot be counted against the budget. Add it to the price table (apps/api/src/pricing.ts) first.`,
        );
      if (!est.totalUsd && !opts.confirm)
        throw new AppError(
          HttpStatus.CONFLICT,
          'BUDGET_UNKNOWN',
          'The cost of this experiment cannot be estimated. Start again with {"confirm": true} to proceed anyway.',
          est,
        );
    }
    // The mock adapter spends no money (its cost is arithmetic on simulated tokens), so the money guards apply to hermes only.
    if (exp.adapter === 'hermes' && est.totalUsd && est.totalUsd.high > exp.budgetUsd && !opts.confirm)
      throw new AppError(
        HttpStatus.CONFLICT,
        'BUDGET_EXCEEDS',
        `Estimated cost up to USD ${est.totalUsd.high.toFixed(2)} exceeds the budget of USD ${exp.budgetUsd.toFixed(2)}. Start again with {"confirm": true} to proceed.`,
        est,
      );
    await this.ds.getRepository(Experiment).update({ id }, { status: 'running', startedAt: new Date() });
    this.kick(id);
    return this.get(id);
  }

  async cancel(id: string): Promise<Experiment> {
    const exp = await this.get(id);
    if (!['draft', 'running', 'paused'].includes(exp.status))
      throw new AppError(HttpStatus.CONFLICT, 'CONFLICT', `Experiment is ${exp.status}; nothing to cancel`);
    await this.ds.getRepository(Experiment).update({ id }, { status: 'cancelled', finishedAt: new Date() });
    await this.ds.getRepository(Trial).update({ experimentId: id, status: 'pending' }, { status: 'cancelled' });
    this.states.get(id)?.controller.abort();
    await this.emitProgress(id);
    return this.get(id);
  }

  /** Re-queues cancelled and infrastructure-failed trials (with a fresh attempt budget) and continues. */
  async resume(id: string, opts: { budgetUsd?: number } = {}): Promise<Experiment> {
    const exp = await this.get(id);
    await this.checkReady(exp);
    if (!['paused', 'cancelled', 'completed'].includes(exp.status))
      throw new AppError(
        HttpStatus.CONFLICT,
        'CONFLICT',
        `Experiment is ${exp.status}; only paused, cancelled or completed experiments can be resumed`,
      );
    // Re-queue cancelled and infrastructure-failed trials with a fresh per-run attempt budget, but only while they are under the
    // cap on total attempts across resumes; trials over it stay `infra_error`, so resume can never loop on a broken trial.
    await this.ds
      .getRepository(Trial)
      .createQueryBuilder()
      .update()
      .set({ status: 'pending', attempt: 0, errorKind: null, errorMessage: null, startedAt: null, finishedAt: null })
      .where('experimentId = :id AND status IN (:...st) AND totalAttempts < :cap', {
        id,
        st: ['cancelled', 'infra_error'],
        cap: this.cfg.maxTotalAttempts,
      })
      .execute();
    await this.ds
      .getRepository(Experiment)
      .update(
        { id },
        { status: 'running', finishedAt: null, statusNote: null, ...(opts.budgetUsd !== undefined && { budgetUsd: opts.budgetUsd }) },
      );
    const st = this.states.get(id);
    if (st?.controller.signal.aborted) st.controller = new AbortController();
    this.kick(id);
    return this.get(id);
  }

  async counts(experimentId: string): Promise<TrialCounts> {
    const rows = await this.ds
      .getRepository(Trial)
      .createQueryBuilder('t')
      .select('t.status', 'status')
      .addSelect('COUNT(*)', 'n')
      .addSelect('SUM(CASE WHEN t.passed = 1 THEN 1 ELSE 0 END)', 'passed')
      .where('t.experimentId = :experimentId', { experimentId })
      .groupBy('t.status')
      .getRawMany<{ status: Trial['status']; n: number; passed: number | null }>();
    const counts = { total: 0, passed: 0 } as TrialCounts;
    for (const s of TRIAL_STATUSES) counts[s] = 0;
    for (const r of rows) {
      counts[r.status] = Number(r.n);
      counts.total += Number(r.n);
      counts.passed += Number(r.passed ?? 0);
    }
    return counts;
  }

  async snapshot(experimentId: string): Promise<ProgressSnapshot> {
    const exp = await this.get(experimentId);
    return { experimentId, status: exp.status, counts: await this.counts(experimentId) };
  }

  /** Resolves when the experiment has nothing in flight and no pump is scheduled. For tests and shutdown. */
  async idle(experimentId: string): Promise<void> {
    for (;;) {
      const st = this.states.get(experimentId);
      if (!st || (!st.pumping && st.inflight.size === 0)) return;
      await Promise.race([...st.inflight, new Promise((r) => setTimeout(r, 5))]);
    }
  }

  private async get(id: string): Promise<Experiment> {
    const exp = await this.ds.getRepository(Experiment).findOneBy({ id });
    if (!exp) throw notFound('Experiment', id);
    return exp;
  }

  private state(id: string): ExperimentState {
    let st = this.states.get(id);
    if (!st) {
      st = { controller: new AbortController(), inflight: new Set(), pumping: false, again: false };
      this.states.set(id, st);
    }
    return st;
  }

  private kick(id: string): void {
    setImmediate(() => void this.pump(id));
  }

  private async pump(id: string): Promise<void> {
    if (this.shuttingDown) return;
    const st = this.state(id);
    if (st.pumping) {
      st.again = true;
      return;
    }
    st.pumping = true;
    try {
      do {
        st.again = false;
        const exp = await this.ds.getRepository(Experiment).findOneBy({ id });
        if (!exp || exp.status !== 'running') return;
        while (st.inflight.size < exp.concurrency) {
          const slot = this.slots.acquire();
          if (slot === null) break; // every concurrency slot is in use (possibly by another experiment); a finishing trial re-pumps
          const trial = await this.claimNext(id);
          if (!trial) {
            this.slots.release(slot);
            break;
          }
          await this.emitTrial(trial);
          const p: Promise<void> = this.runTrial(exp, trial, st.controller.signal, slot).finally(() => {
            this.slots.release(slot);
            st.inflight.delete(p);
            void this.pump(id);
            for (const other of this.states.keys()) if (other !== id) void this.pump(other); // a slot was freed for them too
          });
          st.inflight.add(p);
        }
        if (st.inflight.size === 0) await this.finish(id);
      } while (st.again);
    } catch (e) {
      this.log.error(`pump failed for experiment ${id}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    } finally {
      st.pumping = false;
    }
  }

  private async claimNext(experimentId: string): Promise<Trial | null> {
    const repo = this.ds.getRepository(Trial);
    for (;;) {
      const next = await repo.findOne({ where: { experimentId, status: 'pending' }, order: { ord: 'ASC' } });
      if (!next) return null;
      const r = await repo.update(
        { id: next.id, status: 'pending' },
        { status: 'running', attempt: next.attempt + 1, totalAttempts: next.totalAttempts + 1, startedAt: new Date(), finishedAt: null },
      );
      if (r.affected) return repo.findOneByOrFail({ id: next.id });
    }
  }

  private async runTrial(exp: Experiment, trial: Trial, cancel: AbortSignal, slot: number): Promise<void> {
    try {
      await this.executor.execute(trial, exp, { cancel, shutdown: this.shutdown.signal, slot });
    } catch (e) {
      if (this.shuttingDown) return; // leave it `running`; recover() handles it next boot
      const message = `Runner error: ${e instanceof Error ? e.message : String(e)}`;
      this.log.error(`${message} (trial ${trial.id})`);
      await this.ds
        .getRepository(Trial)
        .update({ id: trial.id }, { status: 'infra_error', errorKind: 'infra_spawn', errorMessage: message, finishedAt: new Date() });
    }
    if (this.shuttingDown) return;
    const done = await this.ds.getRepository(Trial).findOneBy({ id: trial.id });
    if (done) await this.emitTrial(done);
    await this.enforceBudget(exp.id);
    await this.emitProgress(exp.id);
  }

  /** The adapter must be able to run: for Hermes, the binary answers and every provider key is set. */
  private async checkReady(exp: Experiment): Promise<void> {
    if (exp.adapter !== 'hermes') return;
    const frozen = path.join(this.cfg.dataDir, 'experiments', exp.id);
    if (
      !(await fs.stat(frozen).then(
        () => true,
        () => false,
      ))
    )
      throw new AppError(
        HttpStatus.CONFLICT,
        'NO_FROZEN_INPUTS',
        'This experiment has no frozen copy of its fixtures and skill packs (it was imported, or its data directory was removed). Create it again to run it.',
      );
    const probe = await this.adapters.hermes.probe();
    if (!probe.available)
      throw new AppError(
        HttpStatus.CONFLICT,
        'ADAPTER_UNAVAILABLE',
        `The hermes binary is not available: ${probe.error ?? 'unknown error'}`,
      );
    const ids = [exp.baselineConfigId, ...exp.configIds];
    const configs = await this.ds.getRepository(AgentConfig).findBy({ id: In(ids) });
    for (const p of new Set(configs.map((c) => c.provider)))
      if (!process.env[providerKeyEnv(p)])
        throw new AppError(
          HttpStatus.CONFLICT,
          'ADAPTER_UNAVAILABLE',
          `${providerKeyEnv(p)} is not set, so provider "${p}" cannot be used`,
        );
  }

  /** During a run, exceeding the budget pauses the experiment (in-flight trials finish; pending ones wait for `resume`). */
  private async enforceBudget(id: string): Promise<void> {
    const exp = await this.ds.getRepository(Experiment).findOneBy({ id });
    if (!exp || exp.status !== 'running' || exp.adapter !== 'hermes') return;
    const row = await this.ds
      .getRepository(Trial)
      .createQueryBuilder('t')
      .select('COALESCE(SUM(t.costUsd), 0)', 'spent')
      .where('t.experimentId = :id', { id })
      .getRawOne<{ spent: number }>();
    const spent = Number(row?.spent ?? 0);
    if (spent < exp.budgetUsd) return;
    const pending = await this.ds.getRepository(Trial).countBy({ experimentId: id, status: 'pending' });
    if (pending === 0) return;
    const note = `Paused: spent $${spent.toFixed(4)} reached the budget of $${exp.budgetUsd.toFixed(2)} with ${pending} trial(s) pending. Resume with a higher budgetUsd to continue.`;
    const r = await this.ds.getRepository(Experiment).update({ id, status: 'running' }, { status: 'paused', statusNote: note });
    if (r.affected) this.log.warn(`Experiment ${id}: ${note}`);
  }

  private async finish(id: string): Promise<void> {
    const pending = await this.ds.getRepository(Trial).countBy({ experimentId: id, status: 'pending' });
    if (pending > 0) return;
    const r = await this.ds.getRepository(Experiment).update({ id, status: 'running' }, { status: 'completed', finishedAt: new Date() });
    if (r.affected) {
      this.log.log(`Experiment ${id} completed`);
      await this.emitProgress(id);
    }
  }

  private async emitProgress(id: string): Promise<void> {
    this.bus.emit({ experimentId: id, event: 'progress', data: await this.snapshot(id) });
  }

  private emitTrial(t: Trial): Promise<void> {
    this.bus.emit({
      experimentId: t.experimentId,
      event: 'trial',
      data: {
        experimentId: t.experimentId,
        trialId: t.id,
        taskId: t.taskId,
        configId: t.configId,
        repeatIndex: t.repeatIndex,
        status: t.status,
        attempt: t.attempt,
      },
    });
    return this.emitProgress(t.experimentId);
  }
}
