import { canonicalJson } from '../../common/hash';
import type { Scorer } from '../scoring';
import { extractJson, short } from './util';

const getPath = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);

/** Strings are compared after trimming (deeply, inside arrays and objects); numbers by value (JSON.parse makes 30 and 30.00 the same). */
const trimmed = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.trim()
    : Array.isArray(v)
      ? v.map(trimmed)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimmed(x)]))
        : v;

/** The answer contains a JSON object whose named fields equal the expected values. Score = fraction of fields right. */
export const jsonMatchScorer: Scorer = {
  type: 'json_match',
  score(spec, ctx) {
    if (spec.type !== 'json_match') throw new Error('wrong spec');
    const parsed = extractJson(ctx.answer);
    if (parsed === undefined || parsed === null || typeof parsed !== 'object')
      return Promise.resolve({
        score: 0,
        passed: false,
        reason: `The answer is not a JSON object. The answer was "${short(ctx.answer)}".`,
      });
    const bad: string[] = [];
    const fields = Object.entries(spec.expected);
    for (const [path, want] of fields) {
      const got = getPath(parsed, path);
      if (got === undefined) bad.push(`${path}: missing (expected ${canonicalJson(want)})`);
      else if (canonicalJson(trimmed(got)) !== canonicalJson(trimmed(want)))
        bad.push(`${path}: expected ${canonicalJson(want)} but got ${canonicalJson(got)}`);
    }
    const good = fields.length - bad.length;
    return Promise.resolve({
      score: good / fields.length,
      passed: bad.length === 0,
      reason:
        bad.length === 0
          ? `All ${fields.length} JSON field(s) match.`
          : `${good} of ${fields.length} JSON field(s) match. ${bad.join('; ')}.`,
      details: { parsed },
    });
  },
};
