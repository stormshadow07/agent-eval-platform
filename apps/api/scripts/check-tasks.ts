/**
 * Both-ways check of a task set, with no model: for every task, the unmodified fixture must FAIL its scorers and the
 * reference solution (reference-solutions/<set>/<task>/, kept outside the Docker build context) must PASS them.
 * A reference file named answer.json is used as the agent's reply; every other file is copied over the workspace.
 * Usage: npm run check:tasks -w @evals/api -- catalog-pool
 */
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadTaskSetDir } from '../src/tasksets/task-set-loader';
import { buildScoringService } from '../src/scoring/scoring.module';
import { loadConfig } from '../src/config';

const root = path.resolve(__dirname, '../../..');

async function run(setKey: string): Promise<number> {
  const dir = path.join(root, 'task-sets', setKey);
  const refRoot = path.join(root, 'reference-solutions', setKey);
  const set = await loadTaskSetDir(dir);
  const scoring = buildScoringService(loadConfig({}), {
    judge: async () => {
      throw new Error('no judge in this check');
    },
  } as never);
  let bad = 0;
  for (const t of set.file.tasks) {
    const attempt = async (withReference: boolean) => {
      const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'check-task-'));
      let finalText = '';
      if (t.workspaceFixture) await fs.cp(path.join(dir, t.workspaceFixture), ws, { recursive: true });
      if (withReference) {
        const ref = path.join(refRoot, t.key);
        for (const f of await fs.readdir(ref)) {
          if (f === 'answer.json') finalText = await fs.readFile(path.join(ref, f), 'utf8');
          else await fs.cp(path.join(ref, f), path.join(ws, f), { recursive: true });
        }
      }
      const r = await scoring.scoreTrial({ scorers: t.scorers, passThreshold: t.passThreshold ?? 1 } as never, {
        task: { key: t.key, prompts: t.steps.map((s) => s.prompt), passThreshold: t.passThreshold ?? 1 },
        finalText,
        workspaceDir: ws,
        events: [],
        runAs: null,
      });
      await fs.rm(ws, { recursive: true, force: true });
      return r;
    };
    const before = await attempt(false);
    const after = await attempt(true);
    const ok = !before.passed && after.passed;
    if (!ok) bad++;
    console.log(
      `${ok ? 'OK  ' : 'FAIL'} ${t.key.padEnd(28)} unmodified: ${before.passed ? 'PASSES (wrong)' : 'fails'}  reference: ${after.passed ? 'passes' : 'FAILS (wrong): ' + after.results.map((x) => x.reason).join(' | ')}`,
    );
  }
  console.log(`${set.file.tasks.length - bad} of ${set.file.tasks.length} tasks verified both ways`);
  return bad;
}

run(process.argv[2] ?? 'catalog-pool').then(
  (bad) => process.exit(bad ? 1 : 0),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
