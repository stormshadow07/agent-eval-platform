import { Inject, Injectable } from '@nestjs/common';
import type { AdapterName } from '@evals/shared';
import { APP_CONFIG, AppConfig } from '../config';
import type { AgentAdapter } from './adapter';
import { HermesAdapter } from './hermes.adapter';
import { MockAdapter } from './mock.adapter';

/** The adapter is chosen per experiment; this maps the name stored on the experiment to an instance. */
@Injectable()
export class AdapterRegistry {
  readonly hermes: HermesAdapter;
  private readonly adapters: Record<AdapterName, AgentAdapter>;

  constructor(@Inject(APP_CONFIG) cfg: AppConfig) {
    this.hermes = new HermesAdapter(cfg);
    this.adapters = { mock: new MockAdapter(cfg.mock), hermes: this.hermes };
  }

  get(name: AdapterName): AgentAdapter {
    return this.adapters[name];
  }
}
