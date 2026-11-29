import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import type { Request } from 'express';
import { APP_CONFIG, AppConfig } from './config';
import { AppError } from './common/errors';

export const TOKEN_HEADER = 'x-api-token';

/**
 * Every API request must carry the shared token. The agent under test has a shell inside the same container and could
 * otherwise call this API (read answers, change experiments). The token is never in the agent's environment: the web
 * container's nginx adds it, and it is kept in a root-only file. With no token configured (host development) nothing is checked.
 */
@Injectable()
export class ApiTokenGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  canActivate(ctx: ExecutionContext): boolean {
    const expected = this.cfg.apiToken;
    if (!expected) return true;
    const got = ctx.switchToHttp().getRequest<Request>().header(TOKEN_HEADER) ?? '';
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
    throw new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', 'Missing or wrong API token');
  }
}

/**
 * Before the app is built: if API_TOKEN_FILE names a file and API_TOKEN is not set, generate a random token, write it to
 * that file (root-only, 0600) and export it as API_TOKEN for this process. Returns the token, or null when not used.
 */
export async function prepareApiToken(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (env.API_TOKEN) return env.API_TOKEN;
  const file = env.API_TOKEN_FILE;
  if (!file) return null;
  const token = randomBytes(32).toString('hex');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, token, { mode: 0o600 });
  await fs.chmod(file, 0o600);
  env.API_TOKEN = token;
  return token;
}

/** Locks down what the agents must not read: the data directory (database), and makes the trials directory traversable only. */
export async function lockDownDirs(cfg: Pick<AppConfig, 'dataDir' | 'dbPath' | 'trialsDir'>): Promise<void> {
  await fs.mkdir(cfg.dataDir, { recursive: true });
  await fs.mkdir(cfg.trialsDir, { recursive: true });
  await fs.chmod(cfg.dataDir, 0o700);
  // x without r: an agent can enter its own trial directory but cannot list the others
  await fs.chmod(cfg.trialsDir, 0o711);
  for (const suffix of ['', '-wal', '-shm', '-journal']) await fs.chmod(cfg.dbPath + suffix, 0o600).catch(() => undefined);
}
