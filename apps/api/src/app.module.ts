import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfigModule } from './app-config.module';
import { ErrorFilter } from './common/errors';
import { AppConfig, loadConfig } from './config';
import { ConfigsModule } from './configs/configs.module';
import { dataSourceOptions } from './db/data-source';
import { ExperimentsModule } from './experiments/experiments.module';
import { HealthModule } from './health/health.module';
import { RunnerModule } from './runner/runner.module';
import { ApiTokenGuard } from './security';
import { ScoringModule } from './scoring/scoring.module';
import { StatsModule } from './stats/stats.module';
import { TaskSetsModule } from './tasksets/tasksets.module';

/** `overrides` lets tests inject configuration (in-memory database, no backoff) without touching process.env. */
export function buildAppModule(overrides: Partial<AppConfig> = {}) {
  const config: AppConfig = { ...loadConfig(), ...overrides };

  @Module({
    imports: [
      AppConfigModule.forRoot(config),
      TypeOrmModule.forRoot({ ...dataSourceOptions(config.dbPath), migrationsRun: true }),
      HealthModule,
      TaskSetsModule,
      ConfigsModule,
      ScoringModule,
      RunnerModule,
      ExperimentsModule,
      StatsModule,
    ],
    providers: [
      { provide: APP_FILTER, useClass: ErrorFilter },
      { provide: APP_GUARD, useClass: ApiTokenGuard },
    ],
  })
  class AppModule {}
  return AppModule;
}
