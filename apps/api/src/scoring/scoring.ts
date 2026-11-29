import type { ScorerSpec } from '@evals/shared';
import type { Task } from '../db/entities';

export interface ScoreContext {
  task: { key: string; prompts: string[]; passThreshold: number };
  /** Hermes's raw `result.text`. May carry a trailing verifier warning. */
  finalText: string;
  workspaceDir: string;
  /** Stored events of the whole trial, in order, with consecutive text deltas already merged. */
  events: Array<{ type: string; stepIndex: number; payload: Record<string, unknown> }>;
  /** Run `command` scorers as this user (the unprivileged `agent` user in Docker); null runs as the API's own user. */
  runAs: { uid: number; gid: number } | null;
}

export interface ScorerOutcome {
  score: number;
  passed: boolean;
  /** Required: this is what the run page shows. */
  reason: string;
  details?: unknown;
}

/** PLAN section 6. One implementation per scorer type. `answer` is `finalText` without Hermes's trailing notices. */
export interface Scorer {
  readonly type: ScorerSpec['type'];
  score(spec: ScorerSpec, ctx: ScoreContext & { answer: string }): Promise<ScorerOutcome>;
}

export interface ScoredResult extends ScorerOutcome {
  scorerType: string;
}

export interface TrialScore {
  score: number;
  passed: boolean;
  results: ScoredResult[];
}

/**
 * Scoring could not be done for a reason that says nothing about the agent (the judge model was unreachable).
 * The trial becomes an infrastructure error and is excluded from statistics, not scored 0.
 */
export class InfraScoringError extends Error {}

/**
 * Hermes may append a warning after the answer, e.g. "\n\n⚠️ File-mutation verifier: 1 file edit(s) FAILED ..."
 * (docs/spike/sample-run.jsonl). Answer scorers look at the text before it.
 */
export function stripVerifierNotice(text: string): string {
  const i = text.search(/\n*[ \t]*⚠️?[ \t]*File-mutation verifier/);
  return (i === -1 ? text : text.slice(0, i)).trim();
}

export const SCORERS = Symbol('SCORERS');

export class ScoringService {
  private readonly byType = new Map<string, Scorer>();
  /** `timeoutMs`: an overall limit per scorer, so one hung check can never hold a trial (and its slot) forever. */
  constructor(
    scorers: Scorer[],
    private readonly timeoutMs = 120_000,
  ) {
    for (const s of scorers) this.byType.set(s.type, s);
  }

  /** Weighted mean of the scorers; the trial passes when it reaches the task's passThreshold. */
  async scoreTrial(task: Pick<Task, 'scorers' | 'passThreshold'>, ctx: ScoreContext): Promise<TrialScore> {
    const answer = stripVerifierNotice(ctx.finalText);
    const results: ScoredResult[] = [];
    let weighted = 0;
    let totalWeight = 0;
    for (const spec of task.scorers) {
      const scorer = this.byType.get(spec.type);
      let outcome: ScorerOutcome;
      if (!scorer) {
        outcome = { score: 0, passed: false, reason: `Scorer type "${spec.type}" is not implemented; scored 0.` };
      } else {
        try {
          outcome = await this.withTimeout(spec.type, scorer.score(spec, { ...ctx, answer }));
        } catch (e) {
          if (e instanceof InfraScoringError) throw e;
          outcome = { score: 0, passed: false, reason: `Scorer "${spec.type}" crashed: ${e instanceof Error ? e.message : String(e)}` };
        }
      }
      results.push({ scorerType: spec.type, ...outcome });
      weighted += spec.weight * outcome.score;
      totalWeight += spec.weight;
    }
    const score = totalWeight === 0 ? 0 : weighted / totalWeight;
    return { score, passed: score >= task.passThreshold, results };
  }

  private withTimeout(type: string, p: Promise<ScorerOutcome>): Promise<ScorerOutcome> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<ScorerOutcome>((resolve, reject) => {
      timer = setTimeout(() => {
        const msg = `Scorer "${type}" did not finish within ${this.timeoutMs / 1000}s`;
        if (type === 'llm_judge') reject(new InfraScoringError(msg));
        else resolve({ score: 0, passed: false, reason: `${msg}; scored 0.` });
      }, this.timeoutMs);
    });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
  }
}
