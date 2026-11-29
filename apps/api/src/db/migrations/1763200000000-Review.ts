import { MigrationInterface, QueryRunner } from 'typeorm';

/** Review round: attempt cap across resumes, check files per task, configuration label (A/A runs); drop the unused apiTurns. */
export class Review1763200000000 implements MigrationInterface {
  name = 'Review1763200000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "trials" ADD COLUMN "totalAttempts" integer NOT NULL DEFAULT (0)`);
    await q.query(`UPDATE "trials" SET "totalAttempts" = "attempt"`);
    await q.query(`ALTER TABLE "trials" DROP COLUMN "apiTurns"`);
    await q.query(`ALTER TABLE "tasks" ADD COLUMN "checkFiles" text NOT NULL DEFAULT ('[]')`);
    await q.query(`ALTER TABLE "agent_configs" ADD COLUMN "label" varchar NOT NULL DEFAULT ('')`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "agent_configs" DROP COLUMN "label"`);
    await q.query(`ALTER TABLE "tasks" DROP COLUMN "checkFiles"`);
    await q.query(`ALTER TABLE "trials" ADD COLUMN "apiTurns" integer`);
    await q.query(`ALTER TABLE "trials" DROP COLUMN "totalAttempts"`);
  }
}
