import { HttpStatus, Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../config';
import { insertAll, withTx } from '../common/db';
import { AppError, notFound } from '../common/errors';
import { Scrubber } from '../common/scrub';
import { AgentConfig, Experiment, ScoreResult, Task, TaskSet, Trial, TrialEvent } from '../db/entities';

const rows = z.array(z.record(z.unknown()));
/** A self-contained copy of one experiment: everything needed to browse its results without re-running anything. */
export const bundleSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string(),
  experiment: z.record(z.unknown()),
  taskSet: z.record(z.unknown()),
  tasks: rows,
  configs: rows,
  trials: rows,
  events: rows,
  scoreResults: rows,
});
export type Bundle = z.infer<typeof bundleSchema>;

const DATE_FIELDS = new Set(['createdAt', 'startedAt', 'finishedAt']);
const revive = (r: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, DATE_FIELDS.has(k) && typeof v === 'string' ? new Date(v) : v]));
const CHUNK = 200;

@Injectable()
export class ExperimentExportService implements OnApplicationBootstrap {
  private readonly log = new Logger('Import');
  private readonly scrubber: Scrubber;
  constructor(
    private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {
    this.scrubber = new Scrubber(process.env, () => [cfg.apiToken]);
  }

  /** On boot, when the database has no experiments, load every `experiments/*.json` so a clean clone shows real results. */
  async onApplicationBootstrap(): Promise<void> {
    if ((await this.ds.getRepository(Experiment).count()) > 0) return;
    const files = (await fs.readdir(this.cfg.experimentsDir).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
    for (const f of files) {
      try {
        const r = await this.import(JSON.parse(await fs.readFile(path.join(this.cfg.experimentsDir, f), 'utf8')));
        this.log.log(`Imported ${f}: ${r.imported ? `experiment ${r.experimentId}` : 'already present'}`);
      } catch (e) {
        this.log.error(`Could not import ${f}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async export(experimentId: string): Promise<Bundle> {
    const m = this.ds.manager;
    const experiment = await m.findOneBy(Experiment, { id: experimentId });
    if (!experiment) throw notFound('Experiment', experimentId);
    const taskSet = await m.findOneByOrFail(TaskSet, { id: experiment.taskSetId });
    const trials = await m.find(Trial, { where: { experimentId }, order: { ord: 'ASC' } });
    const configIds = [experiment.baselineConfigId, ...experiment.configIds];
    const events: TrialEvent[] = [];
    const scoreResults: ScoreResult[] = [];
    for (const t of trials) {
      events.push(...(await m.find(TrialEvent, { where: { trialId: t.id }, order: { seq: 'ASC' } })));
      scoreResults.push(...(await m.find(ScoreResult, { where: { trialId: t.id }, order: { id: 'ASC' } })));
    }
    const plain = (x: object[]) => JSON.parse(JSON.stringify(x)) as Array<Record<string, unknown>>;
    const bundle: Bundle = {
      version: 1,
      exportedAt: new Date().toISOString(),
      experiment: plain([experiment])[0] as Record<string, unknown>,
      taskSet: plain([taskSet])[0] as Record<string, unknown>,
      tasks: plain(await m.find(Task, { where: { taskSetId: taskSet.id }, order: { key: 'ASC' } })),
      configs: plain(await Promise.all(configIds.map((id) => m.findOneByOrFail(AgentConfig, { id })))),
      trials: plain(trials),
      // ids of events and score results are database-local; they are re-assigned on import
      events: plain(events).map(({ id: _id, ...r }) => r),
      scoreResults: plain(scoreResults).map(({ id: _id, ...r }) => r),
    };
    // Never write a secret into an export: stored data is scrubbed on the way in, and this checks it once more on the way out.
    if (this.scrubber.leaks(JSON.stringify(bundle)))
      throw new AppError(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'EXPORT_BLOCKED',
        'The export contains something that looks like a secret (an API key or token) and was not produced.',
      );
    return bundle;
  }

  /** Idempotent: an experiment whose id already exists is left alone. */
  async import(body: unknown): Promise<{ imported: boolean; experimentId: string }> {
    const parsed = bundleSchema.safeParse(body);
    if (!parsed.success)
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_FAILED',
        'Not a valid experiment export',
        parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const b = parsed.data;
    const experimentId = String(b.experiment.id);
    if (await this.ds.getRepository(Experiment).existsBy({ id: experimentId })) return { imported: false, experimentId };

    await withTx(this.ds, async (m) => {
      // Ids are remapped when the same content already exists under another id (same task set key+version, same configuration hash).
      const taskIdMap = new Map<string, string>();
      let taskSetId = String(b.taskSet.id);
      if (!(await m.findOneBy(TaskSet, { id: taskSetId }))) {
        const clash = await m.findOneBy(TaskSet, { key: String(b.taskSet.key), version: String(b.taskSet.version) });
        if (clash) {
          taskSetId = clash.id;
          const existing = await m.findBy(Task, { taskSetId: clash.id });
          for (const t of b.tasks) {
            const same = existing.find((e) => e.key === t.key);
            if (!same)
              throw new AppError(
                HttpStatus.CONFLICT,
                'CONFLICT',
                `Task ${String(t.key)} is missing from the existing task set ${clash.key}`,
              );
            taskIdMap.set(String(t.id), same.id);
          }
        } else {
          await insertAll(m, TaskSet, [revive(b.taskSet)]);
          await insertAll(m, Task, b.tasks.map(revive));
        }
      }
      const configMap = new Map<string, string>();
      for (const c of b.configs) {
        const byId = await m.findOneBy(AgentConfig, { id: String(c.id) });
        const byHash = byId ? null : await m.findOneBy(AgentConfig, { hash: String(c.hash) });
        if (byId || byHash) configMap.set(String(c.id), (byId ?? (byHash as AgentConfig)).id);
        else {
          await insertAll(m, AgentConfig, [revive(c)]);
          configMap.set(String(c.id), String(c.id));
        }
      }
      const cfgId = (id: unknown) => configMap.get(String(id)) ?? String(id);
      const exp = revive(b.experiment);
      Object.assign(exp, {
        taskSetId,
        baselineConfigId: cfgId(exp.baselineConfigId),
        configIds: (exp.configIds as string[]).map(cfgId),
      });
      await insertAll(m, Experiment, [exp]);
      const trials = b.trials
        .map(revive)
        .map((t) => ({ ...t, configId: cfgId(t.configId), taskId: taskIdMap.get(String(t.taskId)) ?? t.taskId }));
      for (let i = 0; i < trials.length; i += CHUNK) await insertAll(m, Trial, trials.slice(i, i + CHUNK));
      for (let i = 0; i < b.events.length; i += CHUNK) await insertAll(m, TrialEvent, b.events.slice(i, i + CHUNK));
      for (let i = 0; i < b.scoreResults.length; i += CHUNK) await insertAll(m, ScoreResult, b.scoreResults.slice(i, i + CHUNK));
    });
    return { imported: true, experimentId };
  }
}
