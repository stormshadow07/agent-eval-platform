import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cost correction. Hermes reports `tokens.input` as the total prompt including cache reads and writes, but costs had been
 * computed as if cache tokens were extra. This recomputes `costUsd` of every trial from its stored tokens and the price
 * snapshot frozen into the trial. Trials with an llm_judge score result are skipped (their cost includes judge usage; none
 * exist in the stored experiments). No model call is made.
 */
export class RecomputeCosts1763300000000 implements MigrationInterface {
  name = 'RecomputeCosts1763300000000';

  async up(q: QueryRunner): Promise<void> {
    const rows: Array<{
      id: string;
      tokensIn: number;
      tokensOut: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      configSnapshot: string;
    }> = await q.query(
      `SELECT id, tokensIn, tokensOut, cacheReadTokens, cacheWriteTokens, configSnapshot FROM trials
         WHERE tokensIn IS NOT NULL AND id NOT IN (SELECT trialId FROM score_results WHERE scorerType = 'llm_judge')`,
    );
    for (const r of rows) {
      const p = (
        JSON.parse(r.configSnapshot) as {
          pricing?: { inputPerM: number; outputPerM: number; cacheReadPerM: number; cacheWritePerM: number } | null;
        }
      ).pricing;
      if (!p) continue;
      const cr = r.cacheReadTokens ?? 0;
      const cw = r.cacheWriteTokens ?? 0;
      const uncached = Math.max(0, r.tokensIn - cr - cw);
      const cost = (uncached * p.inputPerM + (r.tokensOut ?? 0) * p.outputPerM + cr * p.cacheReadPerM + cw * p.cacheWritePerM) / 1_000_000;
      await q.query(`UPDATE trials SET costUsd = ? WHERE id = ?`, [cost, r.id]);
    }
  }

  async down(): Promise<void> {
    // not reversible: the old values were wrong
  }
}
