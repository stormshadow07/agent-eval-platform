import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { HealthResponse } from '@evals/shared';
import { APP_CONFIG, AppConfig } from '../config';
import { AgentConfig } from '../db/entities';
import { AdapterRegistry } from '../runner/adapter-registry';
import { providerKeyEnv } from '../runner/hermes.adapter';

@Injectable()
export class HealthService {
  constructor(
    private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly adapters: AdapterRegistry,
  ) {}

  async check(): Promise<HealthResponse> {
    await this.ds.query('SELECT 1');
    // Every provider that stored configurations use (and the default, anthropic) must have its key set. Never the key itself.
    const rows = await this.ds
      .getRepository(AgentConfig)
      .createQueryBuilder('c')
      .select('DISTINCT c.provider', 'provider')
      .getRawMany<{ provider: string }>();
    const providerKeys = Object.fromEntries(
      [...new Set(['anthropic', ...rows.map((r) => r.provider)])].map((p) => [p, Boolean(process.env[providerKeyEnv(p)])]),
    );
    const hermes = await this.adapters.hermes.probe(); // calls the hermes binary directly (never the image entrypoint)
    return {
      status: 'ok',
      adapter: this.cfg.adapter,
      hermes: { available: hermes.available, version: hermes.version, ...(hermes.error && { error: hermes.error }) },
      providerKeySet: Object.values(providerKeys).every(Boolean),
      providerKeys,
      database: 'ok',
      time: new Date().toISOString(),
    };
  }
}
