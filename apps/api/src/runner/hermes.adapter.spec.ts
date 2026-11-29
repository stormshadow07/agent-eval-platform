import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parse } from 'yaml';
import type { StreamEvent } from '@evals/shared';
import { AttemptContext } from './adapter';
import { hermesConfigYaml } from './hermes-home';
import { HermesAdapter, providerKeyEnv } from './hermes.adapter';

const KEY = 'sk-test-SECRET-KEY-123';
const SAMPLE = path.join(__dirname, 'fixtures/sample-run.jsonl');

async function tmp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'hermes-adapter-'));
}

function ctxFor(
  trialDir: string,
  over: Partial<AttemptContext['config']> = {},
  signal = new AbortController().signal,
  fixtureDir: string | null = null,
  skillsDir = '/nonexistent',
): AttemptContext {
  return {
    trialId: 't1',
    experimentSeed: 1,
    repeatIndex: 0,
    attempt: 1,
    task: { key: 'k', category: 'file', steps: [], maxTurns: 12, workspaceFixture: null, scorers: [] },
    config: {
      hash: 'h',
      model: 'claude-haiku-4-5',
      provider: 'anthropic',
      toolsets: ['terminal', 'file'],
      skills: [],
      memory: { enabled: false },
      maxTurns: 30,
      ...over,
    },
    trialDir,
    homeDir: path.join(trialDir, 'home'),
    workspaceDir: path.join(trialDir, 'workspace'),
    fixtureDir,
    skillsDir,
    agentUser: null,
    timeoutSec: 60,
    signal,
  };
}

/** A stand-in for the hermes binary: a shell script. */
async function fakeHermes(dir: string, body: string): Promise<string> {
  const file = path.join(dir, 'fake-hermes.sh');
  await fs.writeFile(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

const adapterFor = (bin: string, _skillsDir = '/nonexistent') =>
  new HermesAdapter(
    { hermesBin: bin, runBudgetMarginSec: 10 },
    { PATH: process.env.PATH, ANTHROPIC_API_KEY: KEY, SECRET_OTHER: 'leak-me', HOME: '/root' },
  );

async function collect(a: HermesAdapter, ctx: AttemptContext, prompt = 'hello'): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of a.runStep(ctx, { index: 0, prompt })) out.push(e);
  return out;
}

describe('HermesAdapter command line and environment', () => {
  it('builds the documented argument vector: flags on `chat`, -t always (no --run-budget and no --source: both break `hermes chat` in the pinned image)', () => {
    const a = adapterFor('hermes');
    const ctx = ctxFor('/data/trials/t1', { toolsets: ['terminal', 'file', 'skills'] });
    expect(a.buildArgs(ctx, '/data/trials/t1/prompts/step-0.txt')).toEqual([
      '--in',
      '/data/trials/t1/workspace',
      'chat',
      '--query-file',
      '/data/trials/t1/prompts/step-0.txt',
      '--format',
      'stream-json',
      '-m',
      'claude-haiku-4-5',
      '--provider',
      'anthropic',
      '-t',
      'terminal,file,skills',
      '--max-turns',
      '12', // min(config 30, task 12)
    ]);
  });

  it('passes only an allow-list of the environment plus the provider key, home and write root', () => {
    const env = adapterFor('hermes').buildEnv(ctxFor('/d/t1'), '/d/t1/xdg');
    expect(Object.keys(env).sort()).toEqual([
      'ANTHROPIC_API_KEY',
      'HERMES_HOME',
      'HERMES_WRITE_SAFE_ROOT',
      'HOME',
      'PATH',
      'XDG_RUNTIME_DIR',
    ]);
    expect(env).toMatchObject({
      HERMES_HOME: '/d/t1/home',
      HERMES_WRITE_SAFE_ROOT: '/d/t1/workspace',
      HOME: '/d/t1/home',
      XDG_RUNTIME_DIR: '/d/t1/xdg',
    });
    expect(env.SECRET_OTHER).toBeUndefined();
  });

  it('refuses to run without the provider key', () => {
    const a = new HermesAdapter({ hermesBin: 'hermes', runBudgetMarginSec: 10 }, { PATH: '/bin' });
    expect(() => a.buildEnv(ctxFor('/d'), '/d/xdg')).toThrow(/ANTHROPIC_API_KEY is not set/);
    expect(providerKeyEnv('anthropic')).toBe('ANTHROPIC_API_KEY');
  });

  it('quotes approvals.mode so a YAML 1.1 reader does not turn off into false', () => {
    expect(hermesConfigYaml(ctxFor('/d').config, 50)).toContain('mode: "off"');
  });

  it('writes a minimal config.yaml with the keys PLAN section 5 requires', () => {
    expect(parse(hermesConfigYaml(ctxFor('/d', { maxTurns: 7, memory: { enabled: true } }).config, 50))).toEqual({
      model: { provider: 'anthropic', default: 'claude-haiku-4-5' },
      agent: { max_turns: 7, run_budget_seconds: 50 }, // timeout 60 s minus the 10 s margin
      memory: { memory_enabled: true, user_profile_enabled: true },
      approvals: { mode: 'off' },
      terminal: { backend: 'local' },
    });
    expect(parse(hermesConfigYaml(ctxFor('/d').config, 50)).memory).toEqual({ memory_enabled: false, user_profile_enabled: false });
  });
});

describe('HermesAdapter trial directories', () => {
  it('builds an isolated home: only requested skills, memory only when enabled, fixture in the workspace', async () => {
    const root = await tmp();
    const skills = path.join(root, 'skills');
    await fs.mkdir(path.join(skills, 'catalog-rules'), { recursive: true });
    await fs.writeFile(path.join(skills, 'catalog-rules/SKILL.md'), '---\nname: catalog-rules\n---\n');
    await fs.mkdir(path.join(skills, 'other'), { recursive: true });
    await fs.writeFile(path.join(skills, 'other/SKILL.md'), 'x');
    const fixture = path.join(root, 'fx');
    await fs.mkdir(fixture);
    await fs.writeFile(path.join(fixture, 'data.txt'), 'a\nb\n');
    const a = adapterFor('hermes', skills);

    const on = ctxFor(
      path.join(root, 't-on'),
      {
        skills: ['catalog-rules'],
        toolsets: ['terminal', 'skills'],
        memory: { enabled: true, seedUserMd: 'prefers DD.MM.YYYY', seedMemoryMd: 'fact' },
      },
      undefined,
      fixture,
      skills,
    );
    await a.prepare(on);
    expect(await fs.readFile(path.join(on.homeDir, 'skills/custom/catalog-rules/SKILL.md'), 'utf8')).toContain('name: catalog-rules');
    await expect(fs.stat(path.join(on.homeDir, 'skills/custom/other'))).rejects.toThrow();
    expect(await fs.readFile(path.join(on.homeDir, 'memories/USER.md'), 'utf8')).toBe('prefers DD.MM.YYYY');
    expect(await fs.readFile(path.join(on.homeDir, 'memories/MEMORY.md'), 'utf8')).toBe('fact');
    expect(await fs.readFile(path.join(on.workspaceDir, 'data.txt'), 'utf8')).toBe('a\nb\n');
    const written = parse(await fs.readFile(path.join(on.homeDir, 'config.yaml'), 'utf8'));
    expect(written.approvals.mode).toBe('off');
    expect(written.agent.run_budget_seconds).toBe(50);

    const off = ctxFor(path.join(root, 't-off'));
    await a.prepare(off);
    await expect(fs.stat(path.join(off.homeDir, 'memories'))).rejects.toThrow();
    await expect(fs.stat(path.join(off.homeDir, 'skills'))).rejects.toThrow();
  });

  it('fails clearly when a requested skill pack does not exist', async () => {
    const root = await tmp();
    await expect(
      adapterFor('hermes', path.join(root, 'skills')).prepare(
        ctxFor(path.join(root, 't'), { skills: ['ghost'], toolsets: ['skills'] }, undefined, null, path.join(root, 'skills')),
      ),
    ).rejects.toThrow(/skill pack "ghost" not found/);
  });
});

describe('HermesAdapter subprocess handling (against a fake hermes binary)', () => {
  it('streams events from a real recorded run, parses them and exposes the session id', async () => {
    const dir = await tmp();
    const bin = await fakeHermes(dir, `cat "${SAMPLE}"\necho "session_id: local-abc" >&2`);
    const a = adapterFor(bin);
    const ctx = ctxFor(path.join(dir, 't'));
    await a.prepare(ctx);
    const events = await collect(a, ctx);
    expect(events[0]?.type).toBe('system');
    expect(events.at(-1)).toMatchObject({ type: 'result', exit_code: 0, tokens: { input: 16682, cache_read: 4237 } });
    expect(events.filter((e) => e.type === 'tool_use')).toHaveLength(3);
    const { stderr } = await a.cleanup(ctx);
    expect(stderr).toContain('session_id: local-abc');
  });

  it('writes the prompt to a file and hands it to --query-file, never on the command line', async () => {
    const dir = await tmp();
    const bin = await fakeHermes(dir, `echo "$@" >&2\ncat "$5" >&2\n`);
    const a = adapterFor(bin);
    const ctx = ctxFor(path.join(dir, 't'));
    await a.prepare(ctx);
    await expect(collect(a, ctx, 'rm -rf "$HOME"; echo $(whoami)')).rejects.toThrow(/no events/);
    const { stderr } = await a.cleanup(ctx);
    expect(stderr).toContain('--query-file');
    expect(stderr).toContain('rm -rf "$HOME"; echo $(whoami)'); // read from the file
    expect(stderr?.split('\n')[0]).not.toContain('whoami');
  });

  it('keeps unparseable stdout in stderr and redacts the provider key', async () => {
    const dir = await tmp();
    const bin = await fakeHermes(dir, `echo "not json ${KEY}"\necho "key is ${KEY}" >&2\ncat "${SAMPLE}"`);
    const a = adapterFor(bin);
    const ctx = ctxFor(path.join(dir, 't'));
    await a.prepare(ctx);
    await collect(a, ctx);
    const { stderr } = await a.cleanup(ctx);
    expect(stderr).toContain('[stdout] not json [redacted]');
    expect(stderr).not.toContain(KEY);
  });

  it('throws (an infrastructure error upstream) when hermes dies without any event', async () => {
    const dir = await tmp();
    const a = adapterFor(await fakeHermes(dir, 'echo "boom" >&2\nexit 2'));
    const ctx = ctxFor(path.join(dir, 't'));
    await a.prepare(ctx);
    await expect(collect(a, ctx)).rejects.toThrow(/exited with code 2 and no events: boom/);
  });

  it('kills the whole process group on abort, including grandchildren', async () => {
    const dir = await tmp();
    const marker = path.join(dir, 'grandchild.pid');
    const a = adapterFor(await fakeHermes(dir, `sh -c 'echo $$ > "${marker}"; exec sleep 60' &\nsleep 60`));
    const ac = new AbortController();
    const ctx = ctxFor(path.join(dir, 't'), {}, ac.signal);
    await a.prepare(ctx);
    const run = collect(a, ctx);
    for (let i = 0; i < 100 && !(await fs.stat(marker).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 20));
    const pid = Number((await fs.readFile(marker, 'utf8')).trim());
    expect(() => process.kill(pid, 0)).not.toThrow(); // alive
    ac.abort();
    await run;
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow(); // gone
  });

  it('probe() reports availability and the version line from `hermes --version`', async () => {
    const dir = await tmp();
    const ok = adapterFor(await fakeHermes(dir, 'echo "Hermes Agent v9.9.9"'));
    expect(await ok.probe()).toEqual({ available: true, version: 'Hermes Agent v9.9.9' });
    expect((await adapterFor('/nonexistent/hermes').probe()).available).toBe(false);
  });
});
