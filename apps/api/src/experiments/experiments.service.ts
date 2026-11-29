import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';
import { DataSource, FindOptionsWhere } from 'typeorm';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { insertAll, withTx } from '../common/db';
import { copyTree, hashDir } from '../common/fs-hash';
import type { ExperimentInput, TrialCounts, TrialStatus } from '@evals/shared';
import { AppError, notFound } from '../common/errors';
import { AgentConfig, Experiment, ScoreResult, Task, TaskSet, Trial, TrialEvent } from '../db/entities';
import { RunnerService } from '../runner/runner.service';

const INSERT_CHUNK = 100;

@Injectable()
export class ExperimentsService {
  constructor(
    private readonly ds: DataSource,
    private readonly runner: RunnerService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Creates the experiment and expands it into one pending trial per task x configuration x repeat. */
  async create(input: ExperimentInput): Promise<Experiment & { trialCount: number }> {
    const taskSet = await this.ds.getRepository(TaskSet).findOneBy({ id: input.taskSetId });
    if (!taskSet) throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', `Task set ${input.taskSetId} not found`);
    const configIds = [input.baselineConfigId, ...input.configIds];
    const configs = await this.ds.getRepository(AgentConfig).findBy(configIds.map((id) => ({ id })));
    const missing = configIds.filter((id) => !configs.some((c) => c.id === id));
    if (missing.length)
      throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', `Configuration(s) not found: ${missing.join(', ')}`);
    const tasks = await this.ds.getRepository(Task).find({ where: { taskSetId: taskSet.id }, order: { key: 'ASC' } });

    const experiment = this.ds.getRepository(Experiment).create({
      id: randomUUID(),
      name: input.name,
      taskSetId: taskSet.id,
      taskSetVersion: taskSet.version,
      baselineConfigId: input.baselineConfigId,
      configIds: input.configIds,
      repeats: input.repeats,
      concurrency: input.concurrency,
      budgetUsd: input.budgetUsd,
      seed: input.seed,
      adapter: input.adapter ?? this.cfg.adapter,
      statusNote: null,
      status: 'draft',
      startedAt: null,
      finishedAt: null,
    });
    // Freeze the fixtures and skill packs this experiment uses into data/experiments/<id>/, and run every trial from that copy.
    const skillHashes = await this.freeze(experiment.id, taskSet, tasks, configs, experiment.adapter);
    // Repeat-major order, so a partly finished experiment has balanced data across tasks and configurations.
    const ordered = configIds.map((id) => configs.find((c) => c.id === id) as AgentConfig);
    const rows: Array<Partial<Trial>> = [];
    for (let r = 0; r < input.repeats; r++)
      for (const task of tasks)
        for (const config of ordered)
          rows.push({
            id: randomUUID(),
            experimentId: experiment.id,
            taskId: task.id,
            configId: config.id,
            repeatIndex: r,
            ord: rows.length,
            status: 'pending',
            attempt: 0,
            // The exact configuration used, frozen with the trial (configurations are immutable anyway).
            // The price per million tokens is frozen with the trial, so old results keep the prices they were computed with.
            configSnapshot: {
              ...config,
              createdAt: config.createdAt.toISOString(),
              pricing: this.cfg.prices[config.model] ?? null,
              // content hash of every skill pack the configuration installs, as frozen for this experiment
              skillHashes: Object.fromEntries(config.skills.map((n) => [n, skillHashes[n] ?? null])),
            },
          });
    await withTx(this.ds, async (m) => {
      await m.save(experiment);
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) await insertAll(m, Trial, rows.slice(i, i + INSERT_CHUNK));
    });
    return Object.assign(experiment, { trialCount: rows.length });
  }

  /**
   * Copies what the trials will use into `<data>/experiments/<id>/` (fixtures by task set id, skill packs by name) and returns the
   * content hash of each skill pack. Later edits to task-sets/ or skills/ cannot change a run of this experiment. The real
   * (hermes) adapter refuses a missing skill pack or fixture; the mock adapter does not need them.
   */
  private async freeze(
    id: string,
    taskSet: TaskSet,
    tasks: Task[],
    configs: AgentConfig[],
    adapter: string,
  ): Promise<Record<string, string>> {
    const frozen = path.join(this.cfg.dataDir, 'experiments', id);
    await fs.mkdir(frozen, { recursive: true, mode: 0o700 });
    const need = (what: string) => {
      if (adapter === 'hermes') throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', what);
    };
    for (const fixture of new Set(tasks.map((t) => t.workspaceFixture).filter((f): f is string => Boolean(f)))) {
      const src = path.join(this.cfg.taskSetsDir, taskSet.key, fixture);
      if (
        await fs.stat(src).then(
          (s) => s.isDirectory(),
          () => false,
        )
      )
        await copyTree(src, path.join(frozen, 'fixtures', taskSet.id, fixture));
      else need(`Fixture ${fixture} of task set ${taskSet.key} is not on disk (${src})`);
    }
    const hashes: Record<string, string> = {};
    for (const name of new Set(configs.flatMap((c) => c.skills))) {
      const src = path.join(this.cfg.skillsDir, name);
      if (
        await fs.stat(path.join(src, 'SKILL.md')).then(
          () => true,
          () => false,
        )
      ) {
        await copyTree(src, path.join(frozen, 'skills', name));
        hashes[name] = await hashDir(path.join(frozen, 'skills', name));
      } else need(`Skill pack ${name} is not on disk (${src})`);
    }
    return hashes;
  }

  async list(): Promise<Array<Experiment & { counts: TrialCounts }>> {
    const exps = await this.ds.getRepository(Experiment).find({ order: { createdAt: 'DESC' } });
    return Promise.all(exps.map(async (e) => Object.assign(e, { counts: await this.runner.counts(e.id) })));
  }

  async get(id: string): Promise<Experiment & { counts: TrialCounts }> {
    const e = await this.ds.getRepository(Experiment).findOneBy({ id });
    if (!e) throw notFound('Experiment', id);
    return Object.assign(e, { counts: await this.runner.counts(id) });
  }

  async trials(experimentId: string, f: { taskId?: string; configId?: string; status?: TrialStatus }): Promise<Trial[]> {
    await this.get(experimentId);
    const where: FindOptionsWhere<Trial> = { experimentId };
    if (f.taskId) where.taskId = f.taskId;
    if (f.configId) where.configId = f.configId;
    if (f.status) where.status = f.status;
    return this.ds.getRepository(Trial).find({ where, order: { ord: 'ASC' } });
  }

  /**
   * Per configuration that has a skill pack available: scored trials, and how many of them called `skill_view` (the agent opened a skill pack).
   * A skill is only listed to the agent; whether it is read is the agent's choice, so this is part of the result.
   */
  async skillUsage(experimentId: string): Promise<Record<string, { scored: number; opened: number }>> {
    await this.get(experimentId);
    const rows: Array<{ configId: string; scored: number; opened: number }> = await this.ds.query(
      `SELECT t.configId AS configId, COUNT(*) AS scored,
              SUM(EXISTS (SELECT 1 FROM trial_events e WHERE e.trialId = t.id AND e.type = 'tool_use' AND e.payload LIKE '%"skill_view"%')) AS opened
         FROM trials t WHERE t.experimentId = ? AND t.status = 'scored' GROUP BY t.configId`,
      [experimentId],
    );
    const withSkills = new Set(
      (await this.ds.getRepository(AgentConfig).findBy(rows.map((r) => ({ id: r.configId }))))
        .filter((c) => c.skills.length > 0 && c.toolsets.includes('skills'))
        .map((c) => c.id),
    );
    return Object.fromEntries(
      rows.filter((r) => withSkills.has(r.configId)).map((r) => [r.configId, { scored: Number(r.scored), opened: Number(r.opened) }]),
    );
  }

  async trialDetail(id: string) {
    const trial = await this.ds.getRepository(Trial).findOneBy({ id });
    if (!trial) throw notFound('Trial', id);
    const [events, scoreResults, task] = await Promise.all([
      this.ds.getRepository(TrialEvent).find({ where: { trialId: id }, order: { seq: 'ASC' } }),
      this.ds.getRepository(ScoreResult).find({ where: { trialId: id }, order: { id: 'ASC' } }),
      this.ds.getRepository(Task).findOneBy({ id: trial.taskId }),
    ]);
    return { trial, task, events, scoreResults };
  }
}
