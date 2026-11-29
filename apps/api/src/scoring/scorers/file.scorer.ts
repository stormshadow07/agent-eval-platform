import { promises as fs } from 'fs';
import * as path from 'path';
import type { Scorer, ScorerOutcome } from '../scoring';
import { normalizeText, short } from './util';

const out = (passed: boolean, reason: string): ScorerOutcome => ({ score: passed ? 1 : 0, passed, reason });

/** A workspace file exists, does not exist, equals, contains, or matches a regex. Paths cannot leave the workspace. */
export const fileScorer: Scorer = {
  type: 'file',
  async score(spec, ctx) {
    if (spec.type !== 'file') throw new Error('wrong spec');
    const root = await fs.realpath(ctx.workspaceDir).catch(() => path.resolve(ctx.workspaceDir));
    const target = path.resolve(root, spec.path);
    if (target !== root && !target.startsWith(root + path.sep)) return out(false, `Path "${spec.path}" is outside the workspace.`);
    const real = await fs.realpath(target).catch(() => null);
    if (real !== null && real !== root && !real.startsWith(root + path.sep))
      return out(false, `Path "${spec.path}" resolves outside the workspace.`);

    if (spec.check === 'not_exists')
      return out(real === null, real === null ? `${spec.path} does not exist, as required.` : `${spec.path} exists but should not.`);
    if (real === null) return out(false, `${spec.path} does not exist.`);
    if (spec.check === 'exists') return out(true, `${spec.path} exists.`);

    const content = await fs.readFile(real, 'utf8');
    if (spec.check === 'regex') {
      if (!spec.pattern) return out(false, 'file scorer with check "regex" needs a pattern.');
      const ok = new RegExp(spec.pattern).test(content);
      return out(
        ok,
        ok
          ? `${spec.path} matches /${spec.pattern}/.`
          : `${spec.path} does not match /${spec.pattern}/. Content starts "${short(content)}".`,
      );
    }
    if (spec.expected === undefined) return out(false, `file scorer with check "${spec.check}" needs "expected".`);
    const got = normalizeText(content, spec.normalize);
    const want = normalizeText(spec.expected, spec.normalize);
    const ok = spec.check === 'equals' ? got === want : got.includes(want);
    const verb = spec.check === 'equals' ? 'equals' : 'contains';
    return out(
      ok,
      ok
        ? `${spec.path} ${verb} "${short(want)}".`
        : `${spec.path} does not ${spec.check === 'equals' ? 'equal' : 'contain'} "${short(want)}". Content was "${short(got)}".`,
    );
  },
};
