import { readFileSync } from 'fs';
import * as path from 'path';
import { parseStreamLine } from './stream-parser';

// A real Hermes run captured in Milestone 0 (docs/spike/sample-run.jsonl, copied as a test fixture).
const lines = readFileSync(path.join(__dirname, 'fixtures/sample-run.jsonl'), 'utf8').split('\n');

describe('parseStreamLine', () => {
  const parsed = lines.map(parseStreamLine).filter((p) => p !== null);

  it('parses every line of the real sample run as a known event', () => {
    expect(parsed.length).toBe(lines.filter((l) => l.trim()).length);
    expect(parsed.every((p) => p.kind === 'event')).toBe(true);
  });

  it('keeps the real event order: init, text deltas, tool calls paired by id, one final result', () => {
    const events = parsed.map((p) => (p.kind === 'event' ? p.event : null)).filter((e) => e !== null);
    expect(events[0]).toMatchObject({ type: 'system', subtype: 'init', model: '', session_id: '' });
    expect(events.at(-1)?.type).toBe('result');
    expect(events.filter((e) => e.type === 'result')).toHaveLength(1);
    const uses = events.filter((e) => e.type === 'tool_use');
    const results = events.filter((e) => e.type === 'tool_result');
    expect(uses.map((e) => e.name)).toEqual(['read_file', 'write_file', 'write_file']);
    expect(uses.map((e) => e.tool_call_id)).toEqual(results.map((e) => e.tool_call_id));
    expect(results.map((e) => e.is_error)).toEqual([false, true, false]);
    expect(events.filter((e) => e.type === 'text').length).toBeGreaterThan(10);
  });

  it('reads the result envelope: tokens, session id, and the trailing verifier warning in text', () => {
    const r = parsed.map((p) => (p.kind === 'event' ? p.event : null)).find((e) => e?.type === 'result');
    expect(r).toMatchObject({
      exit_code: 0,
      session_id: expect.stringMatching(/^local-[0-9a-f]{64}$/),
      tokens: { input: 16682, output: 250, total: 16932, cache_read: 4237, cache_write: 4407 },
    });
    expect(r?.type === 'result' && r.text.startsWith('7\n\n')).toBe(true);
    expect(r?.type === 'result' && r.text).toContain('File-mutation verifier');
  });

  it('returns null for blank lines and "other" for noise or unknown event types', () => {
    expect(parseStreamLine('')).toBeNull();
    expect(parseStreamLine('   ')).toBeNull();
    expect(parseStreamLine('[stage2] Fixing ownership...')).toEqual({ kind: 'other', line: '[stage2] Fixing ownership...' });
    expect(parseStreamLine('{"type":"future_event","timestamp":1}')).toMatchObject({ kind: 'other' });
    expect(parseStreamLine('{"type":"text","text":"x"}')).toMatchObject({ kind: 'other' }); // timestamp missing: not trusted
  });
});
