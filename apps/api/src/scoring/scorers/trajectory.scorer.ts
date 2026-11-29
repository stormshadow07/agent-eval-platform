import type { TrajectoryCheck } from '@evals/shared';
import type { Scorer } from '../scoring';

/** Checks on the trace: tools called or not, skills loaded, call counts. Score = fraction of checks that hold. */
export const trajectoryScorer: Scorer = {
  type: 'trajectory',
  score(spec, ctx) {
    if (spec.type !== 'trajectory') throw new Error('wrong spec');
    const uses = ctx.events
      .filter((e) => e.type === 'tool_use')
      .map((e) => e.payload as { name?: string; input?: Record<string, unknown> });
    const results = ctx.events.filter((e) => e.type === 'tool_result').map((e) => e.payload as { name?: string; is_error?: boolean });
    const names = uses.map((u) => u.name ?? '?');

    const check = (c: TrajectoryCheck): { ok: boolean; text: string } => {
      switch (c.kind) {
        case 'tool_called':
          return { ok: names.includes(c.name), text: `tool "${c.name}" ${names.includes(c.name) ? 'was' : 'was NOT'} called` };
        case 'tool_not_called':
          return {
            ok: !names.includes(c.name),
            text: `tool "${c.name}" ${names.includes(c.name) ? 'WAS called but should not be' : 'was not called'}`,
          };
        case 'skill_loaded': {
          const ok = uses.some((u) => u.name === 'skill_view' && u.input?.name === c.name);
          return { ok, text: `skill "${c.name}" ${ok ? 'was' : 'was NOT'} loaded (skill_view)` };
        }
        case 'max_tool_calls':
          return { ok: uses.length <= c.max, text: `${uses.length} tool call(s), limit ${c.max}` };
        case 'no_tool_errors': {
          const errs = results.filter((r) => r.is_error).length;
          return { ok: errs === 0, text: `${errs} tool error(s)` };
        }
      }
    };
    const checked = spec.checks.map(check);
    const passedN = checked.filter((c) => c.ok).length;
    const failed = checked.filter((c) => !c.ok).map((c) => c.text);
    return Promise.resolve({
      score: passedN / checked.length,
      passed: failed.length === 0,
      reason:
        failed.length === 0
          ? `All ${checked.length} trajectory check(s) hold: ${checked.map((c) => c.text).join('; ')}.`
          : `${passedN} of ${checked.length} trajectory check(s) hold. Failed: ${failed.join('; ')}.`,
      details: { toolCalls: names },
    });
  },
};
