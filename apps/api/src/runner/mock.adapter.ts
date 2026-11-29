import type { StreamEvent } from '@evals/shared';
import { sleep } from '../common/async';
import { mulberry32, seedFrom } from '../common/prng';
import type { AgentAdapter, AttemptContext } from './adapter';
import { passProbability } from './mock-model';

export interface MockOptions {
  /** Simulated delay between event groups. 0 in unit tests. */
  latencyMs: number;
  /** Probabilities of each failure mode per attempt, rolled per (trial, attempt). */
  infraRate: number;
  hangRate: number;
  budgetRate: number;
}

export type MockMode = 'pass' | 'wrong' | 'infra' | 'infra-once' | 'hang' | 'stall' | 'budget';

/**
 * Forced behaviour for tests and demos: put `[mock:<mode>]` anywhere in a task prompt.
 * `infra-once` fails on attempt 1 only (retry). `hang` stays silent forever, `stall` emits output then stops (timeout).
 */
export function directiveFrom(prompt: string): MockMode | null {
  const m = /\[mock:(pass|wrong|infra|infra-once|hang|stall|budget)\]/.exec(prompt);
  return (m?.[1] as MockMode | undefined) ?? null;
}

const untilAborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve())));

/** The answer a passing agent gives, derived from the first scorer that names an expected value. */
function expectedAnswer(task: AttemptContext['task']): string {
  for (const s of task.scorers) {
    if (s.type === 'json_match') return JSON.stringify(s.expected);
    if ('expected' in s && typeof s.expected === 'string') return s.expected;
  }
  return 'done';
}

/**
 * Deterministic fake agent. For a given (experiment seed, task, configuration, repeat) it always makes the same
 * pass/fail draw; failure modes are drawn per attempt so a retry can succeed. Events have the same shape as
 * Hermes stream-json.
 */
export class MockAdapter implements AgentAdapter {
  readonly name = 'mock' as const;
  constructor(private readonly opts: MockOptions) {}

  version(): Promise<string | null> {
    return Promise.resolve(null);
  }

  async *runStep(ctx: AttemptContext, step: { index: number; prompt: string }): AsyncGenerator<StreamEvent> {
    const started = Date.now();
    const ev = <T extends StreamEvent['type']>(e: Omit<Extract<StreamEvent, { type: T }>, 'timestamp'>) =>
      ({ ...e, timestamp: Date.now() }) as Extract<StreamEvent, { type: T }>;
    const base = [ctx.experimentSeed, ctx.task.key, ctx.config.hash, ctx.repeatIndex, step.index] as const;
    const failRoll = mulberry32(seedFrom(...base, ctx.attempt, 'fail'))();
    const rng = mulberry32(seedFrom(...base, 'outcome'));
    const sessionId = `local-${seedFrom(...base, ctx.attempt)
      .toString(16)
      .padStart(8, '0')
      .repeat(8)}`;
    const answer = expectedAnswer(ctx.task);

    const directive = directiveFrom(step.prompt);
    const { infraRate, hangRate, budgetRate } = this.opts;
    let mode: MockMode;
    if (directive) mode = directive === 'infra-once' ? (ctx.attempt === 1 ? 'infra' : 'pass') : directive;
    else if (failRoll < infraRate) mode = 'infra';
    else if (failRoll < infraRate + hangRate) mode = 'hang';
    else if (failRoll < infraRate + hangRate + budgetRate) mode = 'budget';
    else mode = rng() < passProbability(ctx.task, ctx.config) ? 'pass' : 'wrong';

    yield ev<'system'>({ type: 'system', subtype: 'init', model: '', session_id: '' });
    await sleep(this.opts.latencyMs, ctx.signal);
    if (ctx.signal.aborted) return;

    const result = (exit_code: number, text: string, input: number, output: number, error: string | null = null) =>
      ev<'result'>({
        type: 'result',
        session_id: sessionId,
        exit_code,
        text,
        tokens: { input, output, total: input + output, cache_read: 0, cache_write: 0 },
        duration_ms: Date.now() - started,
        error,
      });

    if (mode === 'infra') {
      // Same shape as the real no-credentials failure: exit 1, zero tokens, an error string.
      yield result(
        1,
        'Mock infrastructure error: provider returned 529. Your request was not processed.',
        0,
        0,
        'mock provider overloaded (529)',
      );
      return;
    }
    if (mode === 'hang' || mode === 'stall') {
      // `hang` never produces output; `stall` produces some and then stops.
      if (mode === 'stall') yield ev<'text'>({ type: 'text', text: 'Working on it' });
      await untilAborted(ctx.signal);
      return;
    }

    yield ev<'text'>({ type: 'text', text: 'I will ' });
    yield ev<'text'>({ type: 'text', text: 'start by looking at the task.' });
    let inputTokens = 3900 + Math.floor(rng() * 400);
    const tools = toolPlan(ctx, mode === 'budget' ? Math.min(ctx.config.maxTurns, 6) : 1 + Math.floor(rng() * 3));
    let n = 0;
    for (const t of tools) {
      await sleep(this.opts.latencyMs, ctx.signal);
      if (ctx.signal.aborted) return;
      const id = `toolu_mock_${seedFrom(...base, n++).toString(16)}`;
      yield ev<'tool_use'>({ type: 'tool_use', name: t.name, tool_call_id: id, input: t.input });
      await sleep(this.opts.latencyMs, ctx.signal);
      yield ev<'tool_result'>({
        type: 'tool_result',
        name: t.name,
        tool_call_id: id,
        output: JSON.stringify({ ok: true, note: 'mock tool output' }),
        duration_ms: 5 + Math.floor(rng() * 200),
        is_error: false,
      });
      inputTokens += 2000 + Math.floor(rng() * 3000);
    }
    const outputTokens = 60 + Math.floor(rng() * 200) + 40 * tools.length;

    if (mode === 'budget') {
      const text = 'Reached the maximum number of tool-calling turns before finishing.';
      yield ev<'text'>({ type: 'text', text });
      yield result(1, text, inputTokens, outputTokens);
      return;
    }
    const text = mode === 'pass' ? answer : 'I could not work out the answer.';
    yield ev<'text'>({ type: 'text', text });
    yield result(0, text, inputTokens, outputTokens);
  }
}

/** Which tools a mock agent "uses". Deterministic given the task and configuration. */
function toolPlan(ctx: AttemptContext, count: number): Array<{ name: string; input: Record<string, unknown> }> {
  const plan: Array<{ name: string; input: Record<string, unknown> }> = [];
  if (ctx.config.skills.length > 0 && ctx.config.toolsets.includes('skills'))
    plan.push({ name: 'skill_view', input: { name: ctx.config.skills[0] } });
  const pool = ctx.config.toolsets.includes('terminal')
    ? [
        { name: 'terminal', input: { command: 'ls' } },
        { name: 'read_file', input: { path: 'data.txt' } },
        { name: 'write_file', input: { path: 'result.txt', content: 'x' } },
      ]
    : [{ name: 'read_file', input: { path: 'data.txt' } }];
  while (plan.length < count) plan.push(pool[plan.length % pool.length] as (typeof pool)[number]);
  return plan.slice(0, Math.max(count, 0));
}
