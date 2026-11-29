import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { APP_CONFIG, AppConfig } from '../config';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import type { AgentConfigInput } from '@evals/shared';
import { AgentConfig } from '../db/entities';
import { canonicalJson, sha256 } from '../common/hash';
import { AppError, notFound } from '../common/errors';

/** Everything that affects behaviour. The name is a label and is not part of the hash. */
export function configHash(c: Omit<AgentConfigInput, 'name'>): string {
  return sha256(
    canonicalJson({
      label: c.label,
      model: c.model,
      provider: c.provider,
      toolsets: [...c.toolsets].sort(),
      skills: [...c.skills].sort(),
      memory: c.memory,
      maxTurns: c.maxTurns,
    }),
  );
}

@Injectable()
export class ConfigsService {
  constructor(
    private readonly ds: DataSource,
    @Inject(APP_CONFIG) private readonly cfg: Pick<AppConfig, 'skillsDir'>,
  ) {}

  list(): Promise<AgentConfig[]> {
    return this.ds.getRepository(AgentConfig).find({ order: { createdAt: 'DESC' } });
  }

  async get(id: string): Promise<AgentConfig> {
    const c = await this.ds.getRepository(AgentConfig).findOneBy({ id });
    if (!c) throw notFound('Configuration', id);
    return c;
  }

  /**
   * Configurations are immutable. Creating one whose behaviour-relevant content already exists returns the
   * existing row (and its original name) instead of a duplicate.
   */
  async create(input: AgentConfigInput): Promise<{ config: AgentConfig; created: boolean }> {
    const repo = this.ds.getRepository(AgentConfig);
    for (const skill of input.skills) {
      if (!(await fs.stat(path.join(this.cfg.skillsDir, skill, 'SKILL.md')).catch(() => null)))
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_FAILED',
          `Skill pack "${skill}" not found: expected skills/${skill}/SKILL.md`,
        );
    }
    const hash = configHash(input);
    const existing = await repo.findOneBy({ hash });
    if (existing) return { config: existing, created: false };
    const config = repo.create({
      id: randomUUID(),
      name: input.name,
      label: input.label,
      hash,
      model: input.model,
      provider: input.provider,
      toolsets: input.toolsets,
      skills: input.skills,
      memory: input.memory,
      maxTurns: input.maxTurns,
    });
    return { config: await repo.save(config), created: true };
  }
}
