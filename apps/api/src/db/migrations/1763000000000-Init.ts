import { MigrationInterface, QueryRunner } from 'typeorm';

/** Initial schema. Generated from the entities with TypeORM's schema builder (run once, then frozen). */
export class Init1763000000000 implements MigrationInterface {
  name = 'Init1763000000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      'CREATE TABLE "task_sets" ("id" varchar PRIMARY KEY NOT NULL, "key" varchar NOT NULL, "name" varchar NOT NULL, "version" varchar NOT NULL, "description" text NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime(\'now\')), CONSTRAINT "UQ_cffea0e31993b591e9bc70c47f9" UNIQUE ("key", "version"))',
    );
    await q.query(
      'CREATE TABLE "tasks" ("id" varchar PRIMARY KEY NOT NULL, "taskSetId" varchar NOT NULL, "key" varchar NOT NULL, "category" varchar NOT NULL, "steps" text NOT NULL, "workspaceFixture" varchar, "scorers" text NOT NULL, "passThreshold" real NOT NULL, "timeoutSec" real NOT NULL, "maxTurns" integer NOT NULL, CONSTRAINT "UQ_f99375cd3ded5bd954ed19de26e" UNIQUE ("taskSetId", "key"))',
    );
    await q.query(
      'CREATE TABLE "agent_configs" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "hash" varchar NOT NULL, "model" varchar NOT NULL, "provider" varchar NOT NULL, "toolsets" text NOT NULL, "skills" text NOT NULL, "memory" text NOT NULL, "maxTurns" integer NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime(\'now\')), CONSTRAINT "UQ_66f65d3def6080e7eccaa9bf071" UNIQUE ("hash"))',
    );
    await q.query(
      'CREATE TABLE "experiments" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "taskSetId" varchar NOT NULL, "taskSetVersion" varchar NOT NULL, "baselineConfigId" varchar NOT NULL, "configIds" text NOT NULL, "repeats" integer NOT NULL, "concurrency" integer NOT NULL, "budgetUsd" real NOT NULL, "seed" integer NOT NULL, "status" varchar NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime(\'now\')), "startedAt" datetime, "finishedAt" datetime)',
    );
    await q.query('CREATE INDEX "IDX_021f808f6f2af3ea500d585ee0" ON "experiments" ("status") ');
    await q.query(
      'CREATE TABLE "trials" ("id" varchar PRIMARY KEY NOT NULL, "experimentId" varchar NOT NULL, "taskId" varchar NOT NULL, "configId" varchar NOT NULL, "repeatIndex" integer NOT NULL, "ord" integer NOT NULL, "status" varchar NOT NULL, "attempt" integer NOT NULL DEFAULT (0), "score" real, "passed" boolean, "finalText" text, "tokensIn" integer, "tokensOut" integer, "costUsd" real, "durationMs" integer, "toolCallCount" integer, "apiTurns" integer, "exitCode" integer, "errorKind" varchar, "errorMessage" text, "stderr" text, "configSnapshot" text NOT NULL, "adapter" varchar, "hermesVersion" varchar, "startedAt" datetime, "finishedAt" datetime, CONSTRAINT "UQ_769b2b55da7ebad4ce580397d03" UNIQUE ("experimentId", "taskId", "configId", "repeatIndex"))',
    );
    await q.query('CREATE INDEX "IDX_0c79fdc896cbb4709631cca974" ON "trials" ("experimentId", "status") ');
    await q.query(
      'CREATE TABLE "trial_events" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "trialId" varchar NOT NULL, "seq" integer NOT NULL, "stepIndex" integer NOT NULL, "ts" integer NOT NULL, "type" varchar NOT NULL, "payload" text NOT NULL, CONSTRAINT "UQ_7657735d0e7df1be511418fe642" UNIQUE ("trialId", "seq"))',
    );
    await q.query(
      'CREATE TABLE "score_results" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "trialId" varchar NOT NULL, "scorerType" varchar NOT NULL, "score" real NOT NULL, "passed" boolean NOT NULL, "reason" text NOT NULL, "details" text)',
    );
    await q.query('CREATE INDEX "IDX_1e839f7c533aed60dcd5cb3373" ON "score_results" ("trialId") ');
    await q.query(
      'CREATE TABLE "temporary_tasks" ("id" varchar PRIMARY KEY NOT NULL, "taskSetId" varchar NOT NULL, "key" varchar NOT NULL, "category" varchar NOT NULL, "steps" text NOT NULL, "workspaceFixture" varchar, "scorers" text NOT NULL, "passThreshold" real NOT NULL, "timeoutSec" real NOT NULL, "maxTurns" integer NOT NULL, CONSTRAINT "UQ_f99375cd3ded5bd954ed19de26e" UNIQUE ("taskSetId", "key"), CONSTRAINT "FK_db39ddef419fce96ea59e36d7cc" FOREIGN KEY ("taskSetId") REFERENCES "task_sets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)',
    );
    await q.query(
      'INSERT INTO "temporary_tasks"("id", "taskSetId", "key", "category", "steps", "workspaceFixture", "scorers", "passThreshold", "timeoutSec", "maxTurns") SELECT "id", "taskSetId", "key", "category", "steps", "workspaceFixture", "scorers", "passThreshold", "timeoutSec", "maxTurns" FROM "tasks"',
    );
    await q.query('DROP TABLE "tasks"');
    await q.query('ALTER TABLE "temporary_tasks" RENAME TO "tasks"');
    await q.query('DROP INDEX "IDX_021f808f6f2af3ea500d585ee0"');
    await q.query(
      'CREATE TABLE "temporary_experiments" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "taskSetId" varchar NOT NULL, "taskSetVersion" varchar NOT NULL, "baselineConfigId" varchar NOT NULL, "configIds" text NOT NULL, "repeats" integer NOT NULL, "concurrency" integer NOT NULL, "budgetUsd" real NOT NULL, "seed" integer NOT NULL, "status" varchar NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime(\'now\')), "startedAt" datetime, "finishedAt" datetime, CONSTRAINT "FK_694310cf7c092f9fe3433b45eef" FOREIGN KEY ("taskSetId") REFERENCES "task_sets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION)',
    );
    await q.query(
      'INSERT INTO "temporary_experiments"("id", "name", "taskSetId", "taskSetVersion", "baselineConfigId", "configIds", "repeats", "concurrency", "budgetUsd", "seed", "status", "createdAt", "startedAt", "finishedAt") SELECT "id", "name", "taskSetId", "taskSetVersion", "baselineConfigId", "configIds", "repeats", "concurrency", "budgetUsd", "seed", "status", "createdAt", "startedAt", "finishedAt" FROM "experiments"',
    );
    await q.query('DROP TABLE "experiments"');
    await q.query('ALTER TABLE "temporary_experiments" RENAME TO "experiments"');
    await q.query('CREATE INDEX "IDX_021f808f6f2af3ea500d585ee0" ON "experiments" ("status") ');
    await q.query('DROP INDEX "IDX_0c79fdc896cbb4709631cca974"');
    await q.query(
      'CREATE TABLE "temporary_trials" ("id" varchar PRIMARY KEY NOT NULL, "experimentId" varchar NOT NULL, "taskId" varchar NOT NULL, "configId" varchar NOT NULL, "repeatIndex" integer NOT NULL, "ord" integer NOT NULL, "status" varchar NOT NULL, "attempt" integer NOT NULL DEFAULT (0), "score" real, "passed" boolean, "finalText" text, "tokensIn" integer, "tokensOut" integer, "costUsd" real, "durationMs" integer, "toolCallCount" integer, "apiTurns" integer, "exitCode" integer, "errorKind" varchar, "errorMessage" text, "stderr" text, "configSnapshot" text NOT NULL, "adapter" varchar, "hermesVersion" varchar, "startedAt" datetime, "finishedAt" datetime, CONSTRAINT "UQ_769b2b55da7ebad4ce580397d03" UNIQUE ("experimentId", "taskId", "configId", "repeatIndex"), CONSTRAINT "FK_6a16b83eb95f72daa2b93fdc7b4" FOREIGN KEY ("experimentId") REFERENCES "experiments" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)',
    );
    await q.query(
      'INSERT INTO "temporary_trials"("id", "experimentId", "taskId", "configId", "repeatIndex", "ord", "status", "attempt", "score", "passed", "finalText", "tokensIn", "tokensOut", "costUsd", "durationMs", "toolCallCount", "apiTurns", "exitCode", "errorKind", "errorMessage", "stderr", "configSnapshot", "adapter", "hermesVersion", "startedAt", "finishedAt") SELECT "id", "experimentId", "taskId", "configId", "repeatIndex", "ord", "status", "attempt", "score", "passed", "finalText", "tokensIn", "tokensOut", "costUsd", "durationMs", "toolCallCount", "apiTurns", "exitCode", "errorKind", "errorMessage", "stderr", "configSnapshot", "adapter", "hermesVersion", "startedAt", "finishedAt" FROM "trials"',
    );
    await q.query('DROP TABLE "trials"');
    await q.query('ALTER TABLE "temporary_trials" RENAME TO "trials"');
    await q.query('CREATE INDEX "IDX_0c79fdc896cbb4709631cca974" ON "trials" ("experimentId", "status") ');
    await q.query(
      'CREATE TABLE "temporary_trial_events" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "trialId" varchar NOT NULL, "seq" integer NOT NULL, "stepIndex" integer NOT NULL, "ts" integer NOT NULL, "type" varchar NOT NULL, "payload" text NOT NULL, CONSTRAINT "UQ_7657735d0e7df1be511418fe642" UNIQUE ("trialId", "seq"), CONSTRAINT "FK_27bd5981ce8fea74cae38fcba9c" FOREIGN KEY ("trialId") REFERENCES "trials" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)',
    );
    await q.query(
      'INSERT INTO "temporary_trial_events"("id", "trialId", "seq", "stepIndex", "ts", "type", "payload") SELECT "id", "trialId", "seq", "stepIndex", "ts", "type", "payload" FROM "trial_events"',
    );
    await q.query('DROP TABLE "trial_events"');
    await q.query('ALTER TABLE "temporary_trial_events" RENAME TO "trial_events"');
    await q.query('DROP INDEX "IDX_1e839f7c533aed60dcd5cb3373"');
    await q.query(
      'CREATE TABLE "temporary_score_results" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "trialId" varchar NOT NULL, "scorerType" varchar NOT NULL, "score" real NOT NULL, "passed" boolean NOT NULL, "reason" text NOT NULL, "details" text, CONSTRAINT "FK_1e839f7c533aed60dcd5cb33732" FOREIGN KEY ("trialId") REFERENCES "trials" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)',
    );
    await q.query(
      'INSERT INTO "temporary_score_results"("id", "trialId", "scorerType", "score", "passed", "reason", "details") SELECT "id", "trialId", "scorerType", "score", "passed", "reason", "details" FROM "score_results"',
    );
    await q.query('DROP TABLE "score_results"');
    await q.query('ALTER TABLE "temporary_score_results" RENAME TO "score_results"');
    await q.query('CREATE INDEX "IDX_1e839f7c533aed60dcd5cb3373" ON "score_results" ("trialId") ');
  }

  async down(q: QueryRunner): Promise<void> {
    for (const t of ['score_results', 'trial_events', 'trials', 'experiments', 'agent_configs', 'tasks', 'task_sets'])
      await q.query(`DROP TABLE IF EXISTS "${t}"`);
  }
}
