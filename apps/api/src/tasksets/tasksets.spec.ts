import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AppConfig } from '../config';
import { Task, TaskSet } from '../db/entities';
import { loadTaskSetDir } from './task-set-loader';
import { TaskSetsService } from './tasksets.service';
import { memoryDb, testConfig } from '../testing/harness.test-util';

const DEMO = path.resolve(__dirname, '../../../../task-sets/demo');
const YAML = `name: T\ntasks:\n  - key: a\n    category: x\n    steps: [{ prompt: hi }]\n    scorers: [{ type: contains, expected: hi }]\n`;

async function tmpRoot(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-'));
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), body);
  }
  return root;
}

describe('task set loader', () => {
  it('loads the demo set with defaults applied', async () => {
    const s = await loadTaskSetDir(DEMO);
    expect(s.key).toBe('demo');
    expect(s.file.tasks.length).toBeGreaterThanOrEqual(5);
    expect(s.file.tasks[0]).toMatchObject({ passThreshold: 1 });
    expect(s.version).toMatch(/^[0-9a-f]{64}$/);
    expect((await loadTaskSetDir(DEMO)).version).toBe(s.version);
  });

  it('loads the 40-task catalog pool: five categories of eight, json_match only, every task has a page file and a reference answer', async () => {
    const dir = path.resolve(__dirname, '../../../../task-sets/catalog-pool');
    const s = await loadTaskSetDir(dir);
    const cats = ['ages', 'schedules', 'prices', 'programs', 'provider'];
    expect(s.file.tasks).toHaveLength(40);
    expect(cats.map((c) => s.file.tasks.filter((t) => t.category === c).length)).toEqual([8, 8, 8, 8, 8]);
    expect(s.file.tasks.flatMap((t) => t.scorers.map((x) => x.type)).filter((t) => t !== 'json_match')).toEqual([]);
    for (const t of s.file.tasks) {
      const page = (await fs.readdir(path.join(dir, t.workspaceFixture as string))).filter((f) => /^page\.(html|md)$/.test(f));
      expect(page).toHaveLength(1);
      expect(t.steps[0]?.prompt).toContain(page[0]);
      await expect(fs.stat(path.resolve(dir, '../../reference-solutions/catalog-pool', t.key, 'answer.json'))).resolves.toBeTruthy();
    }
  });

  it('the demo set is eight catalog-extraction tasks graded by json_match', async () => {
    const s = await loadTaskSetDir(DEMO);
    expect(s.file.tasks).toHaveLength(8);
    expect(new Set(s.file.tasks.map((t) => t.scorers[0]?.type))).toEqual(new Set(['json_match']));
  });

  it('version changes when a fixture file changes, not otherwise', async () => {
    const root = await tmpRoot({ 'set/tasks.yaml': YAML, 'set/fixtures/f/data.txt': 'one' });
    const v1 = (await loadTaskSetDir(path.join(root, 'set'))).version;
    expect((await loadTaskSetDir(path.join(root, 'set'))).version).toBe(v1);
    await fs.writeFile(path.join(root, 'set/fixtures/f/data.txt'), 'two');
    expect((await loadTaskSetDir(path.join(root, 'set'))).version).not.toBe(v1);
  });

  it.each([
    ['not yaml', ': : :\n- ['],
    ['no tasks', 'name: T\ntasks: []\n'],
    ['unknown scorer', YAML.replace('contains', 'vibes')],
    ['duplicate key', YAML + `  - key: a\n    category: x\n    steps: [{ prompt: hi }]\n    scorers: [{ type: contains, expected: hi }]\n`],
    ['missing fixture', YAML.replace('    steps', '    workspaceFixture: nope\n    steps')],
    ['fixture escaping the directory', YAML.replace('    steps', '    workspaceFixture: ../../etc\n    steps')],
  ])('rejects %s with a readable message', async (_n, yaml) => {
    const root = await tmpRoot({ 'set/tasks.yaml': yaml });
    await expect(loadTaskSetDir(path.join(root, 'set'))).rejects.toThrow(/tasks\.yaml|workspaceFixture|duplicate/);
  });
});

describe('task set sync', () => {
  it('is idempotent, versions changes, and reports invalid sets without aborting the others', async () => {
    const root = await tmpRoot({ 'good/tasks.yaml': YAML, 'bad/tasks.yaml': 'name: T\ntasks: []\n' });
    const ds = await memoryDb();
    const svc = new TaskSetsService(ds, testConfig({ taskSetsDir: root } as Partial<AppConfig>));

    const r1 = await svc.sync();
    expect(r1.synced).toMatchObject([{ key: 'good', tasks: 1, status: 'created' }]);
    expect(r1.errors).toHaveLength(1);
    expect(r1.errors[0]?.key).toBe('bad');

    const r2 = await svc.sync();
    expect(r2.synced[0]).toMatchObject({ status: 'unchanged', id: r1.synced[0]?.id });
    expect(await ds.getRepository(TaskSet).count()).toBe(1);

    await fs.writeFile(path.join(root, 'good/tasks.yaml'), YAML.replace('expected: hi', 'expected: bye'));
    const r3 = await svc.sync();
    expect(r3.synced[0]?.status).toBe('created');
    expect(r3.synced[0]?.id).not.toBe(r1.synced[0]?.id);
    expect(await ds.getRepository(TaskSet).count()).toBe(2); // old version kept for old experiments
    expect(await ds.getRepository(Task).count()).toBe(2);
  });
});
