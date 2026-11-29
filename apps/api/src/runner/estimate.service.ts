import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AgentConfig, Experiment, Trial } from '../db/entities';
import { notFound } from '../common/errors';

export interface UsdRange {
  low: number | null;
  expected: number;
  high: number;
}
export interface Estimate {
  experimentId: string;
  adapter: string;
  pendingTrials: number;
  budgetUsd: number;
  perConfig: Array<{ configId: string; model: string; trials: number; perTrialUsd: UsdRange | null; basis: 'history' | 'spike' | 'none' }>;
  /** Null when any configuration has no basis: the cost is unknown, and we do not guess. */
  totalUsd: UsdRange | null;
  note: string;
}

/**
 * Measured per-trial cost range from the Milestone 0 spike (docs/spike/FINDINGS.md): about $0.004 (no-tool answer),
 * $0.013 (line-count task), $0.021 (skill task) on claude-haiku-4-5, at the ASSUMED Haiku prices of pricing.ts.
 * Only used when there are no past trials to learn from, and only for that model.
 */
const SPIKE_PRIOR: UsdRange = { low: 0.004, expected: 0.013, high: 0.021 };
const MIN_SAMPLES = 3;

@Injectable()
export class EstimateService {
  constructor(private readonly ds: DataSource) {}

  /** Cost estimate from past trials (same configuration, else same model and adapter); the spike range if there is no history. */
  async estimate(experimentId: string): Promise<Estimate> {
    const exp = await this.ds.getRepository(Experiment).findOneBy({ id: experimentId });
    if (!exp) throw notFound('Experiment', experimentId);
    const pending = await this.ds
      .getRepository(Trial)
      .createQueryBuilder('t')
      .select('t.configId', 'configId')
      .addSelect('COUNT(*)', 'n')
      .where('t.experimentId = :id AND t.status = :s', { id: experimentId, s: 'pending' })
      .groupBy('t.configId')
      .getRawMany<{ configId: string; n: number }>();

    const perConfig: Estimate['perConfig'] = [];
    for (const p of pending) {
      const config = await this.ds.getRepository(AgentConfig).findOneByOrFail({ id: p.configId });
      const stats = (where: string, params: Record<string, unknown>) =>
        this.ds
          .getRepository(Trial)
          .createQueryBuilder('t')
          .innerJoin(AgentConfig, 'c', 'c.id = t.configId')
          .select('COUNT(*)', 'c')
          .addSelect('AVG(t.costUsd)', 'avg')
          .addSelect('MIN(t.costUsd)', 'min')
          .addSelect('MAX(t.costUsd)', 'max')
          .where(`t.adapter = :adapter AND t.status = 'scored' AND t.costUsd IS NOT NULL AND t.tokensIn > 0 AND ${where}`, {
            adapter: exp.adapter,
            ...params,
          })
          .getRawOne<{ c: number; avg: number; min: number; max: number }>();
      let h = await stats('t.configId = :cid', { cid: config.id });
      if (!h || Number(h.c) < MIN_SAMPLES) h = await stats('c.model = :model', { model: config.model });
      let perTrialUsd: UsdRange | null = null;
      let basis: Estimate['perConfig'][number]['basis'] = 'none';
      if (h && Number(h.c) >= MIN_SAMPLES) {
        perTrialUsd = { low: Number(h.min), expected: Number(h.avg), high: Number(h.max) };
        basis = 'history';
      } else if (exp.adapter === 'hermes' && config.model === 'claude-haiku-4-5') {
        perTrialUsd = SPIKE_PRIOR;
        basis = 'spike';
      }
      perConfig.push({ configId: config.id, model: config.model, trials: Number(p.n), perTrialUsd, basis });
    }

    const known = perConfig.every((c) => c.perTrialUsd);
    const sum = (f: (c: Estimate['perConfig'][number]) => number) => perConfig.reduce((a, c) => a + f(c), 0);
    const totalUsd = known
      ? {
          low: sum((c) => c.trials * (c.perTrialUsd?.low ?? 0)),
          expected: sum((c) => c.trials * (c.perTrialUsd?.expected ?? 0)),
          high: sum((c) => c.trials * (c.perTrialUsd?.high ?? 0)),
        }
      : null;
    const note = !known
      ? 'No cost history or measurement for at least one model, so the cost is unknown (not guessed).'
      : perConfig.some((c) => c.basis === 'spike')
        ? 'No past trials: using the per-trial range measured in the Milestone 0 spike, at the assumed (unverified) Haiku prices.'
        : 'Based on past trials of the same configuration or model.';
    return { experimentId, adapter: exp.adapter, pendingTrials: sum((c) => c.trials), budgetUsd: exp.budgetUsd, perConfig, totalUsd, note };
  }
}
