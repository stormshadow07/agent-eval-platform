import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { insertAll, withTx } from '../common/db';
import { APP_CONFIG, AppConfig } from '../config';
import { Task, TaskSet } from '../db/entities';
import { notFound } from '../common/errors';
import { findTaskSetDirs, loadTaskSetDir } from './task-set-loader';

export interface SyncReport {
  synced: Array<{ id: string; key: string; version: string; tasks: number; status: 'created' | 'unchanged' }>;
  errors: Array<{ key: string; message: string }>;
}

@Injectable()
export class TaskSetsService {
  constructor(
    private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Reads every task-sets/<key>/tasks.yaml. Unchanged content (same hash) is a no-op; changed content becomes a new version. */
  async sync(): Promise<SyncReport> {
    const report: SyncReport = { synced: [], errors: [] };
    for (const dir of await findTaskSetDirs(this.cfg.taskSetsDir)) {
      const key = dir.split('/').pop() as string;
      try {
        const loaded = await loadTaskSetDir(dir);
        const existing = await this.ds.getRepository(TaskSet).findOneBy({ key: loaded.key, version: loaded.version });
        if (existing) {
          const tasks = await this.ds.getRepository(Task).countBy({ taskSetId: existing.id });
          report.synced.push({ id: existing.id, key, version: existing.version, tasks, status: 'unchanged' });
          continue;
        }
        const id = randomUUID();
        await withTx(this.ds, async (m) => {
          await m.insert(TaskSet, {
            id,
            key: loaded.key,
            name: loaded.file.name,
            version: loaded.version,
            description: loaded.file.description,
          });
          await insertAll(
            m,
            Task,
            loaded.file.tasks.map((t) => ({
              id: randomUUID(),
              taskSetId: id,
              key: t.key,
              category: t.category,
              steps: t.steps,
              workspaceFixture: t.workspaceFixture ?? null,
              scorers: t.scorers,
              passThreshold: t.passThreshold,
              timeoutSec: t.timeoutSec,
              maxTurns: t.maxTurns,
            })),
          );
        });
        report.synced.push({ id, key, version: loaded.version, tasks: loaded.file.tasks.length, status: 'created' });
      } catch (e) {
        report.errors.push({ key, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return report;
  }

  list(): Promise<TaskSet[]> {
    return this.ds.getRepository(TaskSet).find({ order: { createdAt: 'DESC', key: 'ASC' } });
  }

  async get(id: string): Promise<TaskSet & { tasks: Task[] }> {
    const set = await this.ds.getRepository(TaskSet).findOneBy({ id });
    if (!set) throw notFound('Task set', id);
    const tasks = await this.ds.getRepository(Task).find({ where: { taskSetId: id }, order: { key: 'ASC' } });
    return Object.assign(set, { tasks });
  }
}
