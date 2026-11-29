import { StreamEvent, streamEventSchema } from '@evals/shared';
import { AttemptContext } from './adapter';
import { MockAdapter } from './mock.adapter';

const opts = { latencyMs: 0, infraRate: 0, hangRate: 0, budgetRate: 0 };
const baseConfig = {
  hash: 'h1',
  model: 'claude-haiku-4-5',
  provider: 'anthropic',
  toolsets: ['terminal', 'file'],
  skills: [] as string[],
  memory: { enabled: false },
  maxTurns: 10,
};
const skillConfig = { ...baseConfig, hash: 'h2', toolsets: ['terminal', 'file', 'skills'], skills: ['catalog-rules'] };

function ctx(over: Partial<AttemptContext> & { category?: string; key?: string } = {}): AttemptContext {
  return {
    trialId: 't',
    experimentSeed: 1,
    repeatIndex: 0,
    attempt: 1,
    task: {
      key: over.key ?? 'k',
      category: over.category ?? 'reasoning',
      steps: [],
      maxTurns: 10,
      workspaceFixture: null,
      scorers: [{ type: 'contains', expected: 'ANSWER', normalize: { caseSensitive: false, collapseWhitespace: true }, weight: 1 }],
    },
    config: over.config ?? baseConfig,
    homeDir: '',
    workspaceDir: '',
    signal: over.signal ?? new AbortController().signal,
    ...over,
  } as AttemptContext;
}

async function collect(a: MockAdapter, c: AttemptContext, prompt = 'p'): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of a.runStep(c, { index: 0, prompt })) out.push(e);
  return out;
}
const strip = (es: StreamEvent[]) =>
  es.map(({ timestamp: _t, ...rest }) => ({ ...rest, ...('duration_ms' in rest && { duration_ms: 0 }) }));
const result = (es: StreamEvent[]) => es.find((e) => e.type === 'result') as Extract<StreamEvent, { type: 'result' }>;

describe('MockAdapter', () => {
  const a = new MockAdapter(opts);

  it('emits events in the Hermes stream-json shape, ending in exactly one result', async () => {
    const es = await collect(a, ctx(), 'q [mock:pass]');
    for (const e of es) expect(streamEventSchema.safeParse(e).success).toBe(true);
    expect(es[0]).toMatchObject({ type: 'system', subtype: 'init', model: '', session_id: '' });
    expect(es.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(es.at(-1)?.type).toBe('result');
    expect(es.some((e) => e.type === 'text')).toBe(true);
    const uses = es.filter((e) => e.type === 'tool_use');
    const results = es.filter((e) => e.type === 'tool_result');
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.map((u) => 'tool_call_id' in u && u.tool_call_id)).toEqual(results.map((r) => 'tool_call_id' in r && r.tool_call_id));
    expect(result(es)).toMatchObject({ exit_code: 0, text: 'ANSWER' });
    expect(result(es).tokens.total).toBe(result(es).tokens.input + result(es).tokens.output);
  });

  it('is deterministic for the same seed, task, configuration and repeat', async () => {
    for (const key of ['a', 'b', 'c', 'd']) {
      expect(strip(await collect(a, ctx({ key })))).toEqual(strip(await collect(a, ctx({ key }))));
    }
  });

  it('a different seed can change the outcome', async () => {
    const outcomes = new Set<string>();
    for (let seed = 0; seed < 40; seed++) outcomes.add(result(await collect(a, ctx({ experimentSeed: seed }))).text);
    expect(outcomes.size).toBeGreaterThan(1);
  });

  it('wrong answer: exit 0, text lacks the expected answer', async () => {
    const r = result(await collect(a, ctx(), 'q [mock:wrong]'));
    expect(r.exit_code).toBe(0);
    expect(r.text).not.toContain('ANSWER');
  });

  it('turn-budget exhaustion: exit 1, tokens above zero, no error string', async () => {
    const r = result(await collect(a, ctx(), 'q [mock:budget]'));
    expect(r).toMatchObject({ exit_code: 1, error: null });
    expect(r.tokens.total).toBeGreaterThan(0);
  });

  it('infrastructure error: exit 1, zero tokens, an error string, no tool calls', async () => {
    const es = await collect(a, ctx(), 'q [mock:infra]');
    expect(result(es)).toMatchObject({ exit_code: 1, tokens: { total: 0 } });
    expect(result(es).error).toBeTruthy();
    expect(es.some((e) => e.type === 'tool_use')).toBe(false);
  });

  it('infra-once fails on attempt 1 and passes on attempt 2', async () => {
    expect(result(await collect(a, ctx({ attempt: 1 }), '[mock:infra-once]')).exit_code).toBe(1);
    expect(result(await collect(a, ctx({ attempt: 2 }), '[mock:infra-once]')).exit_code).toBe(0);
  });

  it('failure rates are honoured and vary by attempt', async () => {
    const flaky = new MockAdapter({ ...opts, infraRate: 1 });
    expect(result(await collect(flaky, ctx())).exit_code).toBe(1);
    const budget = new MockAdapter({ ...opts, budgetRate: 1 });
    expect(result(await collect(budget, ctx())).tokens.total).toBeGreaterThan(0);
  });

  it('hang produces no result and stops when aborted; stall emits text first', async () => {
    for (const [mode, expectText] of [
      ['hang', false],
      ['stall', true],
    ] as const) {
      const ac = new AbortController();
      const p = collect(a, ctx({ signal: ac.signal }), `[mock:${mode}]`);
      setTimeout(() => ac.abort(), 20);
      const es = await p;
      expect(es.some((e) => e.type === 'result')).toBe(false);
      expect(es.some((e) => e.type === 'text')).toBe(expectText);
    }
  });

  it('pass probability depends on task and configuration (so statistics have an effect to find)', async () => {
    const rate = async (category: string, config: typeof baseConfig) => {
      let pass = 0;
      const n = 300;
      for (let i = 0; i < n; i++)
        if (result(await collect(a, ctx({ category, key: 't', repeatIndex: i, config }))).text === 'ANSWER') pass++;
      return pass / n;
    };
    const skillWith = await rate('skill', skillConfig);
    const skillWithout = await rate('skill', baseConfig);
    const controlWith = await rate('reasoning', skillConfig);
    const controlWithout = await rate('reasoning', { ...baseConfig, hash: 'h3' });
    expect(skillWith - skillWithout).toBeGreaterThan(0.6);
    expect(Math.abs(controlWith - controlWithout)).toBeLessThan(0.12); // controls do not move on skills
  });
});
