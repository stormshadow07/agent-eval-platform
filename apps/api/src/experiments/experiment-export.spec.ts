import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Experiment, Trial, TrialEvent } from '../db/entities';
import { ComparisonService } from '../stats/comparison.service';
import { makeHarness, memoryDb, seedConfig, seedTaskSet, testConfig, waitFor } from '../testing/harness.test-util';
import { ExperimentExportService } from './experiment-export.service';

async function ranExperiment() {
  const h = await makeHarness();
  const { set } = await seedTaskSet(
    h.ds,
    Array.from({ length: 6 }, (_, i) => ({ key: `t${i}`, category: i < 3 ? 'skill' : 'file' })),
  );
  const a = await seedConfig(h.ds, 'A');
  const b = await seedConfig(h.ds, 'B', { toolsets: ['terminal', 'file', 'skills'], skills: ['catalog-rules'] });
  const exp = await h.experiments.create({
    name: 'exported',
    taskSetId: set.id,
    baselineConfigId: a.id,
    configIds: [b.id],
    repeats: 3,
    concurrency: 4,
    budgetUsd: 10,
    seed: 2,
  });
  await h.runner.start(exp.id);
  await waitFor(async () => (await h.ds.getRepository(Experiment).findOneByOrFail({ id: exp.id })).status === 'completed');
  return { h, exp };
}

describe('experiment export and import', () => {
  it('round-trips an experiment into an empty database with identical results', async () => {
    const { h, exp } = await ranExperiment();
    const bundle = await new ExperimentExportService(h.ds, h.cfg).export(exp.id);
    expect(bundle).toMatchObject({ version: 1, trials: expect.any(Array) });
    expect(bundle.trials).toHaveLength(36);

    const fresh = await memoryDb();
    const importer = new ExperimentExportService(fresh, h.cfg);
    expect(await importer.import(JSON.parse(JSON.stringify(bundle)))).toEqual({ imported: true, experimentId: exp.id });
    expect(await importer.import(bundle)).toEqual({ imported: false, experimentId: exp.id }); // idempotent
    expect(await fresh.getRepository(Trial).count()).toBe(36);
    expect(await fresh.getRepository(TrialEvent).count()).toBe(await h.ds.getRepository(TrialEvent).count());
    const t = await fresh.getRepository(Trial).findOneByOrFail({ id: (bundle.trials[0] as { id: string }).id });
    expect(t.configSnapshot.pricing).toBeTruthy();
    expect(t.startedAt).toBeInstanceOf(Date);

    const before = await new ComparisonService(h.ds).comparison(exp.id, {}, 300);
    const after = await new ComparisonService(fresh).comparison(exp.id, {}, 300);
    expect(after).toEqual(before);
  });

  it('rejects something that is not an export', async () => {
    const svc = new ExperimentExportService(await memoryDb(), testConfig());
    await expect(svc.import({ hello: 'world' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('imports every JSON file in the experiments directory on boot, only when the database has no experiments', async () => {
    const { h, exp } = await ranExperiment();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'exp-'));
    await fs.writeFile(path.join(dir, 'a.json'), JSON.stringify(await new ExperimentExportService(h.ds, h.cfg).export(exp.id)));
    await fs.writeFile(path.join(dir, 'broken.json'), '{nope');
    const fresh = await memoryDb();
    const svc = new ExperimentExportService(fresh, testConfig({ experimentsDir: dir }));
    await svc.onApplicationBootstrap();
    expect(await fresh.getRepository(Experiment).count()).toBe(1);
    await fresh.getRepository(Experiment).update({ id: exp.id }, { name: 'edited' });
    await svc.onApplicationBootstrap(); // not empty any more: nothing happens
    expect((await fresh.getRepository(Experiment).findOneByOrFail({ id: exp.id })).name).toBe('edited');
  });
});
