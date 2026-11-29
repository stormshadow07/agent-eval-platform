import { promises as fs } from 'fs';
import * as path from 'path';
import { Scalar, stringify } from 'yaml';
import type { AttemptContext } from './adapter';

/**
 * Hermes's own wall-clock cap. It is set in config.yaml and NOT with `--run-budget`: with the flag, `hermes chat` in
 * the pinned image fails with "Unsupported gateway CLI options: --run-budget ... use agent.run_budget_seconds in
 * config.yaml" and exit 1 with zero tokens (seen in a real run on 2026-11-24).
 */
export const runBudgetSeconds = (timeoutSec: number, marginSec: number): number => Math.max(5, Math.floor(timeoutSec - marginSec));

export function hermesConfigYaml(config: AttemptContext['config'], runBudgetSec: number): string {
  return stringify({
    model: { provider: config.provider, default: config.model },
    agent: { max_turns: config.maxTurns, run_budget_seconds: runBudgetSec },
    // Both flags, so "memory off" removes memory text and the memory tool (FINDINGS section 7).
    memory: { memory_enabled: config.memory.enabled, user_profile_enabled: config.memory.enabled },
    // Default is "smart"; "off" keeps behaviour independent of the approval classifier (FINDINGS keyed results, row 3).
    // Quoted on purpose: Hermes reads YAML with PyYAML (YAML 1.1), where a bare `off` is the boolean false.
    approvals: { mode: Object.assign(new Scalar('off'), { type: 'QUOTE_DOUBLE' as const }) },
    terminal: { backend: 'local' },
  });
}

async function chownTree(dir: string, uid: number, gid: number): Promise<void> {
  await fs.chown(dir, uid, gid);
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await chownTree(full, uid, gid);
    else await fs.chown(full, uid, gid);
  }
}

export interface HomeBuildOptions {
  runBudgetMarginSec: number;
}

/**
 * Builds a fresh, isolated trial: an empty Hermes home with only what the configuration asks for, and a workspace
 * holding the task fixture. Nothing is shared between trials. Existing contents (a previous attempt) are discarded.
 */
export async function buildTrialDirs(ctx: AttemptContext, opts: HomeBuildOptions): Promise<{ xdgDir: string; promptDir: string }> {
  await fs.rm(ctx.trialDir, { recursive: true, force: true });
  const xdgDir = path.join(ctx.trialDir, 'xdg');
  const promptDir = path.join(ctx.trialDir, 'prompts');
  for (const d of [ctx.homeDir, ctx.workspaceDir, xdgDir, promptDir]) await fs.mkdir(d, { recursive: true });
  await fs.writeFile(
    path.join(ctx.homeDir, 'config.yaml'),
    hermesConfigYaml(ctx.config, runBudgetSeconds(ctx.timeoutSec, opts.runBudgetMarginSec)),
  );

  if (ctx.config.memory.enabled) {
    const memDir = path.join(ctx.homeDir, 'memories');
    await fs.mkdir(memDir, { recursive: true });
    if (ctx.config.memory.seedMemoryMd) await fs.writeFile(path.join(memDir, 'MEMORY.md'), ctx.config.memory.seedMemoryMd);
    if (ctx.config.memory.seedUserMd) await fs.writeFile(path.join(memDir, 'USER.md'), ctx.config.memory.seedUserMd);
  }

  for (const name of ctx.config.skills) {
    const src = path.join(ctx.skillsDir, name);
    if (!(await fs.stat(path.join(src, 'SKILL.md')).catch(() => null)))
      throw new Error(`skill pack "${name}" not found (expected ${src}/SKILL.md)`);
    await fs.cp(src, path.join(ctx.homeDir, 'skills', 'custom', name), { recursive: true });
  }
  if (ctx.fixtureDir) await fs.cp(ctx.fixtureDir, ctx.workspaceDir, { recursive: true });

  if (ctx.agentUser) {
    const { uid, gid } = ctx.agentUser;
    // The whole trial directory belongs to this slot's unix user and is private to it (0700): no other slot's agent can list or
    // read it. The database, the source and every other trial belong to root or to other users.
    await chownTree(ctx.trialDir, uid, gid);
    await fs.chmod(xdgDir, 0o700);
    await fs.chmod(ctx.trialDir, 0o700);
  }
  return { xdgDir, promptDir };
}
