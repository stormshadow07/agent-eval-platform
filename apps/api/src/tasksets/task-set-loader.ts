import { promises as fs } from 'fs';
import * as path from 'path';
import { parse } from 'yaml';
import { TaskSetFile, taskSetFileSchema } from '@evals/shared';
import { hashDir } from '../common/fs-hash';

export interface LoadedTaskSet {
  key: string;
  file: TaskSetFile;
  /** sha256 over tasks.yaml and every other file in the directory (fixtures included). */
  version: string;
}

/** Parses and validates one task-set directory. Throws an Error with a readable message on any problem. */
export async function loadTaskSetDir(dir: string): Promise<LoadedTaskSet> {
  const key = path.basename(dir);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(key)) throw new Error(`directory name "${key}" must be lowercase letters, digits, "-" or "_"`);
  const yamlPath = path.join(dir, 'tasks.yaml');
  const raw = await fs.readFile(yamlPath, 'utf8');
  let doc: unknown;
  try {
    doc = parse(raw);
  } catch (e) {
    throw new Error(`tasks.yaml is not valid YAML: ${(e as Error).message}`);
  }
  const parsed = taskSetFileSchema.safeParse(doc);
  if (!parsed.success)
    throw new Error(
      `tasks.yaml failed validation: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`,
    );

  for (const t of parsed.data.tasks) {
    if (!t.workspaceFixture) continue;
    const fixture = path.resolve(dir, t.workspaceFixture);
    if (!fixture.startsWith(path.resolve(dir) + path.sep))
      throw new Error(`task "${t.key}": workspaceFixture must stay inside the task set directory`);
    const stat = await fs.stat(fixture).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`task "${t.key}": workspaceFixture "${t.workspaceFixture}" is not a directory`);
  }

  return { key, file: parsed.data, version: await hashDir(dir) };
}

/** All subdirectories of `root` that contain a tasks.yaml. */
export async function findTaskSetDirs(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const dirs: string[] = [];
  for (const e of entries) {
    if (e.isDirectory() && (await fs.stat(path.join(root, e.name, 'tasks.yaml')).catch(() => null))) dirs.push(path.join(root, e.name));
  }
  return dirs.sort();
}
