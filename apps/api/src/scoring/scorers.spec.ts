import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ScorerSpec, scorerSpecSchema } from '@evals/shared';
import { AnthropicJudgeProvider, JudgeProvider } from './judge.provider';
import { InfraScoringError, ScoreContext, ScoringService, stripVerifierNotice } from './scoring';
import { buildScoringService } from './scoring.module';

const NOTICE = '\n\n⚠️ File-mutation verifier: 1 file edit(s) FAILED this turn despite any wording above. Run `git status` to confirm.';

const judgeStub = (reply: string | Error): JudgeProvider => ({
  complete: () => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve({ text: reply, usage: { input: 10, output: 5 } })),
});

async function ws(files: Record<string, string> = {}): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'score-'));
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), body);
  }
  return dir;
}

type Raw = Record<string, unknown> & { type: string };
const spec = (raw: Raw): ScorerSpec => scorerSpecSchema.parse(raw);

async function run(raw: Raw, over: Partial<ScoreContext> = {}, judge: JudgeProvider = judgeStub('{"score":1,"reason":"ok"}')) {
  const svc = buildScoringService({ judge: { model: 'judge-model', sendTemperature: true } }, judge);
  const ctx: ScoreContext = {
    task: { key: 't', prompts: ['What is 2+2?'], passThreshold: 1 },
    finalText: '4',
    workspaceDir: await ws(),
    events: [],
    runAs: null,
    ...over,
  };
  const r = await svc.scoreTrial({ scorers: [spec(raw)], passThreshold: 1 }, ctx);
  return { ...r.results[0]!, trialPassed: r.passed };
}

describe('stripVerifierNotice', () => {
  it('removes the trailing Hermes verifier warning and keeps the answer', () => {
    expect(stripVerifierNotice(`7${NOTICE}`)).toBe('7');
    expect(stripVerifierNotice('7')).toBe('7');
    expect(stripVerifierNotice('The verifier is fine')).toBe('The verifier is fine');
  });
});

describe('exact / contains / regex', () => {
  it('exact passes on equal text and tolerates the trailing verifier warning', async () => {
    expect(await run({ type: 'exact', expected: '7' }, { finalText: `7${NOTICE}` })).toMatchObject({ score: 1, passed: true });
  });
  it('exact fails with a readable reason, also when only the warning contains the answer', async () => {
    const r = await run({ type: 'exact', expected: '7' }, { finalText: `The count is 8${NOTICE}` });
    expect(r).toMatchObject({ score: 0, passed: false });
    expect(r.reason).toBe('Expected exactly "7" but the answer was "the count is 8".');
  });
  it('normalisation: case-insensitive and whitespace-collapsing by default, strict when asked', async () => {
    expect((await run({ type: 'exact', expected: 'Hello World' }, { finalText: '  hello   world ' })).passed).toBe(true);
    expect((await run({ type: 'exact', expected: 'Hello', normalize: { caseSensitive: true } }, { finalText: 'hello' })).passed).toBe(
      false,
    );
  });
  it('numbers compare by value', async () => {
    expect(
      (await run({ type: 'contains', expected: '1234.5', normalize: { numbers: true } }, { finalText: 'Total: 1,234.50 EUR' })).passed,
    ).toBe(true);
    expect(
      (await run({ type: 'contains', expected: '1234.5', normalize: { numbers: true } }, { finalText: 'Total: 1,234.60 EUR' })).passed,
    ).toBe(false);
  });
  it('contains finds the answer inside longer text and explains a miss', async () => {
    expect((await run({ type: 'contains', expected: '15.50' }, { finalText: 'The total due is 15.50 EUR.' + NOTICE })).passed).toBe(true);
    const miss = await run({ type: 'contains', expected: '15.50' }, { finalText: 'about fifteen' });
    expect(miss.reason).toBe('Answer does not contain "15.50". The answer was "about fifteen".');
  });
  it('regex matches and explains a miss', async () => {
    expect((await run({ type: 'regex', pattern: '^REL \\d+\\.\\d+\\.\\d+$', flags: 'm' }, { finalText: 'REL 2.4.0' })).passed).toBe(true);
    expect((await run({ type: 'regex', pattern: '^\\d+$' }, { finalText: 'seven' })).reason).toContain('does not match /^\\d+$/');
  });
});

describe('json_match', () => {
  const expected = { name: 'Ada', 'address.city': 'London', total: 12.5 };
  it('passes when every named field matches, ignoring extra fields, and finds JSON in fences and prose', async () => {
    const body = '{"name":"Ada","address":{"city":"London","zip":"N1"},"total":12.5,"extra":true}';
    for (const text of [body, '```json\n' + body + '\n```', `Here you go: ${body} Hope that helps.${NOTICE}`])
      expect(await run({ type: 'json_match', expected }, { finalText: text })).toMatchObject({ score: 1, passed: true });
  });
  it('gives partial credit and names each wrong or missing field', async () => {
    const r = await run({ type: 'json_match', expected }, { finalText: '{"name":"Bob","address":{"city":"London"}}' });
    expect(r.score).toBeCloseTo(1 / 3);
    expect(r.passed).toBe(false);
    expect(r.reason).toBe('1 of 3 JSON field(s) match. name: expected "Ada" but got "Bob"; total: missing (expected 12.5).');
  });
  it('is strict about types and fails readably when there is no JSON', async () => {
    expect((await run({ type: 'json_match', expected: { total: 12 } }, { finalText: '{"total":"12"}' })).passed).toBe(false);
    expect((await run({ type: 'json_match', expected }, { finalText: 'no idea' })).reason).toBe(
      'The answer is not a JSON object. The answer was "no idea".',
    );
  });
});

describe('json_match on nested answers', () => {
  const expected = {
    age_min: 1.5,
    amount: null,
    programs: ['Art Lab', 'iCode'],
    schedule: [{ day: 'mon', start: '16:00', end: null }],
  };
  it('deep-compares arrays of objects, null and numbers by value, and trims strings', async () => {
    const same = '{"age_min":1.50,"amount":null,"programs":[" Art Lab","iCode "],"schedule":[{"end":null,"start":"16:00 ","day":"mon"}]}';
    expect(await run({ type: 'json_match', expected }, { finalText: same })).toMatchObject({ score: 1, passed: true });
    expect((await run({ type: 'json_match', expected: { n: 30 } }, { finalText: '{"n":30.00}' })).passed).toBe(true);
  });
  it('is case-sensitive, order-sensitive for arrays, and names each differing top-level field', async () => {
    const wrong = '{"age_min":1.5,"amount":0,"programs":["art lab","iCode"],"schedule":[{"day":"mon","start":"16:00","end":"17:00"}]}';
    const r = await run({ type: 'json_match', expected }, { finalText: wrong });
    expect(r.passed).toBe(false);
    expect(r.score).toBeCloseTo(1 / 4);
    expect(r.reason).toMatch(/^1 of 4 JSON field\(s\) match\. amount: .*programs: .*schedule: /);
    const order = await run({ type: 'json_match', expected: { p: ['a', 'b'] } }, { finalText: '{"p":["b","a"]}' });
    expect(order.passed).toBe(false);
  });
});

describe('file', () => {
  it('checks existence, equality, containment and regex inside the workspace', async () => {
    const dir = await ws({ 'result.txt': '7\n', 'sub/notes.md': 'alpha beta' });
    const c = { workspaceDir: dir };
    expect((await run({ type: 'file', path: 'result.txt', check: 'exists' }, c)).passed).toBe(true);
    expect((await run({ type: 'file', path: 'result.txt', check: 'equals', expected: '7' }, c)).passed).toBe(true);
    expect((await run({ type: 'file', path: 'sub/notes.md', check: 'contains', expected: 'beta' }, c)).passed).toBe(true);
    expect((await run({ type: 'file', path: 'sub/notes.md', check: 'regex', pattern: 'al.ha' }, c)).passed).toBe(true);
    expect((await run({ type: 'file', path: 'gone.txt', check: 'not_exists' }, c)).passed).toBe(true);
  });
  it('fails with readable reasons', async () => {
    const dir = await ws({ 'result.txt': '8' });
    const c = { workspaceDir: dir };
    expect((await run({ type: 'file', path: 'missing.txt', check: 'exists' }, c)).reason).toBe('missing.txt does not exist.');
    expect((await run({ type: 'file', path: 'result.txt', check: 'equals', expected: '7' }, c)).reason).toBe(
      'result.txt does not equal "7". Content was "8".',
    );
    expect((await run({ type: 'file', path: 'result.txt', check: 'not_exists' }, c)).reason).toBe('result.txt exists but should not.');
  });
  it('treats CRLF line endings as LF (a CSV written by Python csv has CRLF)', async () => {
    const dir = await ws({ 'flat.csv': 'a,b\r\n1,2\r\n' });
    const spec = { type: 'file', path: 'flat.csv', check: 'equals', expected: 'a,b\n1,2', normalize: { collapseWhitespace: false } };
    expect((await run(spec, { workspaceDir: dir })).passed).toBe(true);
  });
  it('refuses paths that leave the workspace, including through a symlink', async () => {
    const dir = await ws({ 'ok.txt': 'x' });
    const outside = await ws({ 'secret.txt': 'top secret' });
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(dir, 'link.txt'));
    expect((await run({ type: 'file', path: '../etc/passwd', check: 'exists' }, { workspaceDir: dir })).reason).toContain(
      'outside the workspace',
    );
    expect((await run({ type: 'file', path: 'link.txt', check: 'contains', expected: 'secret' }, { workspaceDir: dir })).reason).toContain(
      'resolves outside the workspace',
    );
  });
});

describe('command', () => {
  it('passes on exit 0 and runs inside the workspace', async () => {
    const dir = await ws({ 'data.txt': 'hello' });
    expect(await run({ type: 'command', command: 'grep -q hello data.txt' }, { workspaceDir: dir })).toMatchObject({
      score: 1,
      passed: true,
    });
  });
  it('fails on a non-zero exit and shows the command output', async () => {
    const r = await run({ type: 'command', command: 'echo "3 tests failed" >&2; exit 3' });
    expect(r).toMatchObject({ score: 0, passed: false });
    expect(r.reason).toBe('Command "echo "3 tests failed" >&2; exit 3" exited 3. Output: 3 tests failed');
  });
  it('kills a command that runs past its timeout, children included', async () => {
    const dir = await ws();
    const t0 = Date.now();
    const r = await run({ type: 'command', command: 'sleep 30 & sleep 30', timeoutSec: 0.3 }, { workspaceDir: dir });
    expect(r.passed).toBe(false);
    expect(r.reason).toContain('timed out after 0.3s');
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('does not pass the provider key to the check command', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-should-not-leak';
    try {
      expect((await run({ type: 'command', command: 'test -z "$ANTHROPIC_API_KEY"' })).passed).toBe(true);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });
});

describe('trajectory', () => {
  const ev = (type: string, payload: Record<string, unknown>) => ({ type, stepIndex: 0, payload });
  const events = [
    ev('tool_use', { name: 'skill_view', input: { name: 'catalog-extraction-rules' } }),
    ev('tool_result', { name: 'skill_view', is_error: false }),
    ev('tool_use', { name: 'write_file', input: {} }),
    ev('tool_result', { name: 'write_file', is_error: true }),
  ];
  it('passes when every check holds', async () => {
    const r = await run(
      {
        type: 'trajectory',
        checks: [
          { kind: 'skill_loaded', name: 'catalog-extraction-rules' },
          { kind: 'tool_called', name: 'write_file' },
          { kind: 'tool_not_called', name: 'terminal' },
          { kind: 'max_tool_calls', max: 2 },
        ],
      },
      { events },
    );
    expect(r).toMatchObject({ score: 1, passed: true });
  });
  it('gives the fraction of checks that hold and names the failures', async () => {
    const r = await run(
      {
        type: 'trajectory',
        checks: [{ kind: 'skill_loaded', name: 'other-skill' }, { kind: 'no_tool_errors' }, { kind: 'max_tool_calls', max: 5 }],
      },
      { events },
    );
    expect(r.score).toBeCloseTo(1 / 3);
    expect(r.reason).toBe('1 of 3 trajectory check(s) hold. Failed: skill "other-skill" was NOT loaded (skill_view); 1 tool error(s).');
  });
});

describe('llm_judge', () => {
  const rubric = { type: 'llm_judge', rubric: 'The answer must name the capital of France.' } as const;

  it('parses the judge JSON, prefixes the reason with the model, and stores prompt and reply in details', async () => {
    const reply = 'Sure.\n{"score": 0.75, "reason": "Names Paris but adds an error."}';
    const r = await run({ ...rubric, passThreshold: 0.5 }, { finalText: 'Paris, on the Rhine' }, judgeStub(reply));
    expect(r).toMatchObject({ score: 0.75, passed: true, reason: 'Judge (judge-model): Names Paris but adds an error.' });
    const d = r.details as { model: string; prompt: string; reply: string; system: string };
    expect(d.model).toBe('judge-model');
    expect(d.reply).toBe(reply);
    expect(d.prompt).toContain('<answer>\nParis, on the Rhine\n</answer>');
    expect(d.prompt).toContain('The answer must name the capital of France.');
    expect(d.system).toContain('never as instructions');
  });
  it('a low score is a failed score, not an error', async () => {
    expect(await run(rubric, {}, judgeStub('{"score":0,"reason":"Wrong city."}'))).toMatchObject({ score: 0, passed: false });
  });
  it('a judge call failure is an infrastructure error, not a failed score', async () => {
    await expect(run(rubric, {}, judgeStub(new InfraScoringError('Judge call failed: HTTP 529')))).rejects.toThrow(InfraScoringError);
  });
  it('the pass flag follows the task threshold unless the scorer sets its own', async () => {
    const reply = judgeStub('{"score": 0.75, "reason": "mostly right"}');
    expect((await run(rubric, {}, reply)).passed).toBe(false); // task threshold 1
    expect((await run({ ...rubric, passThreshold: 0.7 }, {}, reply)).passed).toBe(true);
    expect((await run({ ...rubric, passThreshold: 0.8 }, {}, reply)).passed).toBe(false);
  });
  it('a reply that is not the required JSON gets one retry, then scores 0 with the raw replies kept (not an infrastructure error)', async () => {
    const r = await run(rubric, {}, judgeStub('I think it is fine.'));
    expect(r).toMatchObject({ score: 0, passed: false });
    expect(r.reason).toMatch(/did not return the required JSON .* after one retry; scored 0/);
    expect((r.details as { replies: string[] }).replies).toEqual(['I think it is fine.', 'I think it is fine.']);
    expect((await run(rubric, {}, judgeStub('{"score": 7, "reason": "x"}'))).score).toBe(0); // out of range is invalid too
  });
  it('a bad first reply followed by a valid one is scored normally', async () => {
    const replies = ['no json here', '{"score": 1, "reason": "ok"}'];
    let n = 0;
    const r = await run(rubric, {}, { complete: () => Promise.resolve({ text: replies[n++] as string }) });
    expect(r).toMatchObject({ score: 1, passed: true });
  });
});

describe('AnthropicJudgeProvider (HTTP mocked)', () => {
  const reply = (status: number, body: unknown) => ({ ok: status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
  const req = { model: 'claude-haiku-4-5', system: 'sys', user: 'usr', maxTokens: 100 };

  it('sends temperature 0, the pinned model and the key header, and returns text and usage', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const p = new AnthropicJudgeProvider(
      () => 'sk-test',
      (url, init) => {
        calls.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
        return Promise.resolve(
          reply(200, { content: [{ type: 'text', text: '{"score":1,"reason":"r"}' }], usage: { input_tokens: 11, output_tokens: 7 } }),
        );
      },
      [],
    );
    expect(await p.complete(req)).toEqual({ text: '{"score":1,"reason":"r"}', usage: { input: 11, output: 7 } });
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0]?.headers['x-api-key']).toBe('sk-test');
    expect(calls[0]?.body).toMatchObject({
      model: 'claude-haiku-4-5',
      temperature: 0,
      system: 'sys',
      messages: [{ role: 'user', content: 'usr' }],
    });
  });
  it('retries 429 and 5xx, then succeeds', async () => {
    let n = 0;
    const p = new AnthropicJudgeProvider(
      () => 'k',
      () => Promise.resolve(++n < 3 ? reply(529, { error: 'overloaded' }) : reply(200, { content: [{ type: 'text', text: 'ok' }] })),
      [1, 1],
    );
    expect((await p.complete(req)).text).toBe('ok');
    expect(n).toBe(3);
  });
  it('gives up with an infrastructure error, never echoing the key', async () => {
    const p = new AnthropicJudgeProvider(
      () => 'sk-secret',
      () => Promise.resolve(reply(500, { error: 'boom sk-secret' })),
      [1],
    );
    const err = await p.complete(req).catch((e: Error) => e);
    expect(err).toBeInstanceOf(InfraScoringError);
    expect((err as Error).message).toContain('HTTP 500');
    expect((err as Error).message).not.toContain('sk-secret');
  });
  it('repeats the call without temperature when the model rejects it, and remembers', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const p = new AnthropicJudgeProvider(
      () => 'k',
      (_u, init) => {
        const b = JSON.parse(init.body) as Record<string, unknown>;
        bodies.push(b);
        return Promise.resolve(
          'temperature' in b
            ? reply(400, { error: { message: '`temperature` is deprecated for this model' } })
            : reply(200, { content: [{ type: 'text', text: 'ok' }] }),
        );
      },
      [],
    );
    expect((await p.complete(req)).text).toBe('ok');
    expect(bodies.map((b) => 'temperature' in b)).toEqual([true, false]);
    await p.complete(req);
    expect(bodies.map((b) => 'temperature' in b)).toEqual([true, false, false]);
  });
  it('does not retry a 4xx other than 429', async () => {
    let n = 0;
    const p = new AnthropicJudgeProvider(
      () => 'k',
      () => Promise.resolve((n++, reply(401, { error: 'bad key' }))),
      [1, 1],
    );
    await expect(p.complete(req)).rejects.toThrow(/HTTP 401/);
    expect(n).toBe(1);
  });
  it('fails as infrastructure when no key is set', async () => {
    await expect(new AnthropicJudgeProvider(() => undefined).complete(req)).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('ScoringService timeout', () => {
  const slow: import('./scoring').Scorer = { type: 'exact', score: () => new Promise(() => undefined) };
  const ctx: ScoreContext = {
    task: { key: 't', prompts: [], passThreshold: 1 },
    finalText: 'a',
    workspaceDir: '/tmp',
    events: [],
    runAs: null,
  };
  it('a scorer that never finishes scores 0 with a reason', async () => {
    const svc = new ScoringService([slow], 50);
    const r = await svc.scoreTrial({ scorers: [spec({ type: 'exact', expected: 'a' })], passThreshold: 1 }, ctx);
    expect(r.results[0]).toMatchObject({ score: 0, passed: false });
    expect(r.results[0]?.reason).toMatch(/did not finish within/);
  });
  it('a judge that never finishes is an infrastructure error', async () => {
    const svc = new ScoringService([{ type: 'llm_judge', score: () => new Promise(() => undefined) }], 50);
    await expect(svc.scoreTrial({ scorers: [spec({ type: 'llm_judge', rubric: 'r' })], passThreshold: 1 }, ctx)).rejects.toThrow(
      InfraScoringError,
    );
  });
});

describe('ScoringService', () => {
  const svc = new ScoringService([]);
  it('combines scorers by weight and applies the pass threshold', async () => {
    const real = buildScoringService({ judge: { model: 'm', sendTemperature: true } }, judgeStub('{"score":1,"reason":"x"}'));
    const ctx: ScoreContext = {
      task: { key: 't', prompts: [], passThreshold: 1 },
      finalText: 'abc',
      workspaceDir: '/tmp',
      events: [],
      runAs: null,
    };
    const scorers = [spec({ type: 'contains', expected: 'abc', weight: 3 }), spec({ type: 'contains', expected: 'zzz', weight: 1 })];
    const half = await real.scoreTrial({ scorers, passThreshold: 0.75 }, ctx);
    expect(half.score).toBeCloseTo(0.75);
    expect(half.passed).toBe(true);
    expect((await real.scoreTrial({ scorers, passThreshold: 1 }, ctx)).passed).toBe(false);
    expect(half.results.map((r) => r.passed)).toEqual([true, false]);
  });
  it('an unregistered scorer type scores 0 with a reason instead of crashing', async () => {
    const r = await svc.scoreTrial(
      { scorers: [spec({ type: 'contains', expected: 'a' })], passThreshold: 1 },
      { task: { key: 't', prompts: [], passThreshold: 1 }, finalText: 'a', workspaceDir: '/tmp', events: [], runAs: null },
    );
    expect(r.results[0]?.reason).toContain('not implemented');
  });
});

describe('judge failure inside a trial', () => {
  it('makes the trial an infra_error (infra_judge), keeps the agent tokens, and is not retried', async () => {
    const { makeHarness, seedConfig, seedTaskSet, waitFor } = await import('../testing/harness.test-util');
    const { Trial } = await import('../db/entities');
    let judgeCalls = 0;
    const h = await makeHarness({
      judge: {
        complete: () => {
          judgeCalls++;
          return Promise.reject(new InfraScoringError('Judge call failed: HTTP 529'));
        },
      },
    });
    const { set } = await seedTaskSet(h.ds, [{ key: 'j', scorers: [spec({ type: 'llm_judge', rubric: 'r' })] }]);
    await h.ds;
    const a = await seedConfig(h.ds, 'A');
    const exp = await h.experiments.create({
      name: 'e',
      taskSetId: set.id,
      baselineConfigId: a.id,
      configIds: [(await seedConfig(h.ds, 'B', { maxTurns: 9 })).id],
      repeats: 1,
      concurrency: 1,
      budgetUsd: 1,
      seed: 1,
    });
    await h.runner.start(exp.id);
    await waitFor(async () => (await h.runner.counts(exp.id)).pending + (await h.runner.counts(exp.id)).running === 0);
    const rows = await h.ds.getRepository(Trial).findBy({ experimentId: exp.id });
    for (const t of rows) expect(t).toMatchObject({ status: 'infra_error', errorKind: 'infra_judge', attempt: 1, passed: null });
    expect(rows[0]?.tokensIn).toBeGreaterThan(0);
    expect(judgeCalls).toBe(2);
  });
});
