import { ChildProcess, execFile, spawn } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { createInterface } from 'readline';
import type { StreamEvent } from '@evals/shared';
import type { AppConfig } from '../config';
import type { AgentAdapter, AttemptContext } from './adapter';
import { buildTrialDirs } from './hermes-home';
import { reapProcessesOfHome } from './reap';
import { parseStreamLine } from './stream-parser';

/**
 * Provider to API-key environment variable. Only `anthropic` has been exercised. For any other provider this falls back to
 * `<PROVIDER>_API_KEY`, which is a guess to be confirmed when a second provider is added.
 */
export const providerKeyEnv = (provider: string): string =>
  provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : `${provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;

/** The only variables passed through from the API's environment (the Hermes image's own, plus locale and timezone). */
const PASS_THROUGH = [
  'PATH',
  'LANG',
  'LC_ALL',
  'TZ',
  'PYTHONUNBUFFERED',
  'PYTHONDONTWRITEBYTECODE',
  'PLAYWRIGHT_BROWSERS_PATH',
  'HERMES_RUNTIME_DIR',
  'HERMES_PYTHON',
  'HERMES_WEB_DIST',
  'HERMES_TUI_DIR',
];
const STDERR_CAP = 200_000;
const FAIL_TTL_MS = 30_000;

interface AttemptState {
  stderr: string;
  secret: string;
}

export interface HermesProbe {
  available: boolean;
  version: string | null;
  error?: string;
}

/**
 * Runs `hermes chat ... --format stream-json` as a subprocess (PLAN section 5). Always the binary, never the image
 * entrypoint. One process group per step, killed on abort.
 */
export class HermesAdapter implements AgentAdapter {
  readonly name = 'hermes' as const;
  private readonly attempts = new Map<string, AttemptState>();
  private probeCache: { value: HermesProbe; at: number } | null = null;

  constructor(
    private readonly cfg: Pick<AppConfig, 'hermesBin' | 'runBudgetMarginSec'>,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  /** `hermes --version`, cached on success and retried after 30 s on failure. */
  probe(): Promise<HermesProbe> {
    if (this.probeCache && (this.probeCache.value.available || Date.now() - this.probeCache.at < FAIL_TTL_MS))
      return Promise.resolve(this.probeCache.value);
    return new Promise((resolve) => {
      execFile(
        this.cfg.hermesBin,
        ['--version'],
        { timeout: 20_000, env: { PATH: this.env.PATH ?? '', HERMES_HOME: path.join(tmpdir(), 'hermes-probe') } },
        (err, stdout) => {
          const value: HermesProbe = err
            ? { available: false, version: null, error: `${(err as NodeJS.ErrnoException).code ?? 'error'}: ${err.message.split('\n')[0]}` }
            : { available: true, version: stdout.split('\n')[0]?.trim() || null };
          this.probeCache = { value, at: Date.now() };
          resolve(value);
        },
      );
    });
  }

  async version(): Promise<string | null> {
    return (await this.probe()).version;
  }

  /** The exact argument vector. Exposed for tests. */
  buildArgs(ctx: AttemptContext, promptFile: string): string[] {
    const maxTurns = Math.min(ctx.config.maxTurns, ctx.task.maxTurns);
    return [
      '--in',
      ctx.workspaceDir,
      'chat',
      '--query-file',
      promptFile,
      '--format',
      'stream-json',
      '-m',
      ctx.config.model,
      '--provider',
      ctx.config.provider,
      '-t',
      ctx.config.toolsets.join(','),
      '--max-turns',
      String(maxTurns),
      // No `--source`: any value other than the default routes `hermes chat` through the gateway, which then fails
      // ("Gateway does not support source 'eval'"; docs/spike/FINDINGS.md, M4 findings).
    ];
  }

  /** Environment for the child: an allow-list, never the API's whole environment. */
  buildEnv(ctx: AttemptContext, xdgDir: string): Record<string, string> {
    const env: Record<string, string> = {};
    for (const k of PASS_THROUGH) if (this.env[k]) env[k] = this.env[k] as string;
    const keyVar = providerKeyEnv(ctx.config.provider);
    const key = this.env[keyVar];
    if (!key) throw new Error(`${keyVar} is not set, so the Hermes adapter cannot call provider "${ctx.config.provider}"`);
    env[keyVar] = key;
    Object.assign(env, { HERMES_HOME: ctx.homeDir, HERMES_WRITE_SAFE_ROOT: ctx.workspaceDir, HOME: ctx.homeDir, XDG_RUNTIME_DIR: xdgDir });
    return env;
  }

  private xdg(ctx: AttemptContext): string {
    return path.join(ctx.trialDir, 'xdg');
  }

  async prepare(ctx: AttemptContext): Promise<void> {
    const keyVar = providerKeyEnv(ctx.config.provider);
    this.attempts.set(ctx.trialId, { stderr: '', secret: this.env[keyVar] ?? '' });
    await reapProcessesOfHome(ctx.homeDir); // a daemon left by a previous attempt would hold the old state.db
    await buildTrialDirs(ctx, {
      runBudgetMarginSec: this.cfg.runBudgetMarginSec,
    });
  }

  async *runStep(ctx: AttemptContext, step: { index: number; prompt: string }): AsyncGenerator<StreamEvent> {
    const st = this.attempts.get(ctx.trialId);
    if (!st) throw new Error('prepare() was not called for this attempt');
    // Prompts go through a file, never through shell interpolation.
    const promptFile = path.join(ctx.trialDir, 'prompts', `step-${step.index}.txt`);
    await fs.writeFile(promptFile, step.prompt, { mode: 0o644 });

    const child = spawn(this.cfg.hermesBin, this.buildArgs(ctx, promptFile), {
      cwd: ctx.workspaceDir,
      env: this.buildEnv(ctx, this.xdg(ctx)),
      detached: true, // own process group, so the whole tree can be killed
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(ctx.agentUser ?? {}),
    });
    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    };
    ctx.signal.addEventListener('abort', killGroup, { once: true });
    if (ctx.signal.aborted) killGroup();

    let spawnError: Error | null = null;
    child.once('error', (e) => (spawnError = e));
    const exited = new Promise<number | null>((resolve) => {
      child.once('close', (code) => resolve(code));
      child.once('error', () => resolve(null));
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (st.stderr.length < STDERR_CAP) st.stderr += d.toString('utf8');
    });

    let sawEvent = false;
    try {
      if (child.stdout) {
        for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
          const parsed = parseStreamLine(line);
          if (!parsed) continue;
          if (parsed.kind === 'event') {
            sawEvent = true;
            yield parsed.event;
          } else if (st.stderr.length < STDERR_CAP) st.stderr += `[stdout] ${parsed.line}\n`;
        }
      }
      const code = await exited;
      if (!sawEvent && !ctx.signal.aborted) {
        throw new Error(
          spawnError
            ? `could not start hermes: ${(spawnError as Error).message}`
            : `hermes exited with code ${code} and no events: ${this.scrub(st, st.stderr).slice(-500)}`,
        );
      }
    } finally {
      ctx.signal.removeEventListener('abort', killGroup);
      killGroup(); // also if the consumer stopped early
      await this.waitClosed(child, exited);
      await reapProcessesOfHome(ctx.homeDir); // the gateway daemon runs in its own session: the group kill misses it
    }
  }

  private async waitClosed(child: ChildProcess, exited: Promise<number | null>): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }

  async cleanup(ctx: AttemptContext): Promise<{ stderr?: string }> {
    const st = this.attempts.get(ctx.trialId);
    this.attempts.delete(ctx.trialId);
    await reapProcessesOfHome(ctx.homeDir);
    // A run killed during Hermes's start-up may not have written gateway.pid yet; look again once it would have.
    setTimeout(() => void reapProcessesOfHome(ctx.homeDir), 20_000).unref();
    return st ? { stderr: this.scrub(st, st.stderr) } : {};
  }

  /** The provider key must never reach the database or logs, even if Hermes echoed it. */
  private scrub(st: AttemptState, text: string): string {
    return st.secret ? text.split(st.secret).join('[redacted]') : text;
  }
}
