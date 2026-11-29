import { MigrationInterface, QueryRunner } from 'typeorm';

/** M4: cache token counts and session id on trials; per-experiment adapter and a status note (budget pause). */
export class HermesAdapter1763100000000 implements MigrationInterface {
  name = 'HermesAdapter1763100000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "trials" ADD COLUMN "cacheReadTokens" integer`);
    await q.query(`ALTER TABLE "trials" ADD COLUMN "cacheWriteTokens" integer`);
    await q.query(`ALTER TABLE "trials" ADD COLUMN "sessionId" varchar`);
    await q.query(`ALTER TABLE "experiments" ADD COLUMN "adapter" varchar NOT NULL DEFAULT 'mock'`);
    await q.query(`ALTER TABLE "experiments" ADD COLUMN "statusNote" text`);
  }

  async down(q: QueryRunner): Promise<void> {
    for (const [t, c] of [
      ['trials', 'cacheReadTokens'],
      ['trials', 'cacheWriteTokens'],
      ['trials', 'sessionId'],
      ['experiments', 'adapter'],
      ['experiments', 'statusNote'],
    ] as const)
      await q.query(`ALTER TABLE "${t}" DROP COLUMN "${c}"`);
  }
}
