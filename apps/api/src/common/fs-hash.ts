import { promises as fs } from 'fs';
import * as path from 'path';
import { sha256 } from './hash';

/** Files that never count as content: Python bytecode caches appear whenever someone runs a fixture's tests. */
export const IGNORED = (name: string): boolean => name === '__pycache__' || name.endsWith('.pyc') || name === '.DS_Store';

/** Relative paths (forward slashes) of every file under `dir`, sorted, without ignored names. */
export async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(full, base)));
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/** sha256 over the relative paths and contents of every file under `dir`. */
export async function hashDir(dir: string): Promise<string> {
  const parts: string[] = [];
  for (const rel of await listFiles(dir)) parts.push(rel, sha256(await fs.readFile(path.join(dir, rel))));
  return sha256(parts.join('\n'));
}

/** Copies a directory tree, skipping ignored names. */
export async function copyTree(src: string, dst: string): Promise<void> {
  await fs.cp(src, dst, { recursive: true, filter: (s) => !IGNORED(path.basename(s)) });
}
