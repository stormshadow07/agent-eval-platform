import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { promises as fs } from 'fs';
import * as path from 'path';
import { buildAppModule } from './app.module';
import { loadConfig } from './config';
import { lockDownDirs, prepareApiToken } from './security';

async function bootstrap(): Promise<void> {
  const log = new Logger('Bootstrap');
  await prepareApiToken(); // before loadConfig: it reads API_TOKEN
  const cfg = loadConfig();
  await fs.mkdir(path.dirname(cfg.dbPath), { recursive: true });
  const app = await NestFactory.create<NestExpressApplication>(buildAppModule());
  app.useBodyParser('json', { limit: '100mb' }); // experiment exports are imported through POST /api/experiments/import
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();
  await lockDownDirs(cfg); // after the database exists
  await app.listen(cfg.port, '0.0.0.0');
  log.log(`API on :${cfg.port}, adapter=${cfg.adapter}, db=${cfg.dbPath}, trials=${cfg.trialsDir}`);
  if (!cfg.apiToken) log.warn('No API token configured: every request is accepted. Fine for host development, not for Docker.');
}
void bootstrap();
