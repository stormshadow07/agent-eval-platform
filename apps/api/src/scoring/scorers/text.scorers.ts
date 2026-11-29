import type { Scorer, ScorerOutcome } from '../scoring';
import { normalizeText, short } from './util';

const out = (passed: boolean, reason: string): ScorerOutcome => ({ score: passed ? 1 : 0, passed, reason });

/** The whole answer (without Hermes's trailing verifier notice) equals the expected text. */
export const exactScorer: Scorer = {
  type: 'exact',
  score(spec, ctx) {
    if (spec.type !== 'exact') throw new Error('wrong spec');
    const got = normalizeText(ctx.answer, spec.normalize);
    const want = normalizeText(spec.expected, spec.normalize);
    return Promise.resolve(
      out(
        got === want,
        got === want ? `Answer equals "${short(want)}".` : `Expected exactly "${short(want)}" but the answer was "${short(got)}".`,
      ),
    );
  },
};

export const containsScorer: Scorer = {
  type: 'contains',
  score(spec, ctx) {
    if (spec.type !== 'contains') throw new Error('wrong spec');
    const ok = normalizeText(ctx.answer, spec.normalize).includes(normalizeText(spec.expected, spec.normalize));
    return Promise.resolve(
      out(
        ok,
        ok
          ? `Answer contains "${short(spec.expected)}".`
          : `Answer does not contain "${short(spec.expected)}". The answer was "${short(ctx.answer)}".`,
      ),
    );
  },
};

export const regexScorer: Scorer = {
  type: 'regex',
  score(spec, ctx) {
    if (spec.type !== 'regex') throw new Error('wrong spec');
    const ok = new RegExp(spec.pattern, spec.flags).test(ctx.answer);
    return Promise.resolve(
      out(ok, ok ? `Answer matches /${spec.pattern}/.` : `Answer does not match /${spec.pattern}/. The answer was "${short(ctx.answer)}".`),
    );
  },
};
