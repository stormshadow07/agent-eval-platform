import { agentConfigInputSchema, experimentInputSchema } from '@evals/shared';
import { ConfigsService } from './configs.service';
import { memoryDb } from '../testing/harness.test-util';

const base = { name: 'A', model: 'claude-haiku-4-5', toolsets: ['terminal', 'file'] };

describe('configuration input', () => {
  it('applies defaults', () => {
    expect(agentConfigInputSchema.parse(base)).toMatchObject({
      provider: 'anthropic',
      skills: [],
      memory: { enabled: false },
      maxTurns: 30,
    });
  });
  it('requires toolsets (Hermes fails without -t)', () => {
    expect(agentConfigInputSchema.safeParse({ ...base, toolsets: [] }).success).toBe(false);
  });
  it('requires the skills toolset when skills are listed', () => {
    const r = agentConfigInputSchema.safeParse({ ...base, skills: ['catalog-rules'] });
    expect(r.success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...base, toolsets: ['terminal', 'skills'], skills: ['catalog-rules'] }).success).toBe(true);
  });
  it('rejects memory seeds when memory is off', () => {
    expect(agentConfigInputSchema.safeParse({ ...base, memory: { enabled: false, seedUserMd: 'x' } }).success).toBe(false);
  });
});

describe('experiment input', () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  it('rejects the baseline in configIds and duplicates', () => {
    expect(experimentInputSchema.safeParse({ name: 'e', taskSetId: id(1), baselineConfigId: id(2), configIds: [id(2)] }).success).toBe(
      false,
    );
    expect(
      experimentInputSchema.safeParse({ name: 'e', taskSetId: id(1), baselineConfigId: id(2), configIds: [id(3), id(3)] }).success,
    ).toBe(false);
    expect(experimentInputSchema.parse({ name: 'e', taskSetId: id(1), baselineConfigId: id(2), configIds: [id(3)] })).toMatchObject({
      repeats: 5,
      concurrency: 2,
    });
  });
});

describe('ConfigsService', () => {
  it('is content-addressed: same behaviour returns the existing row regardless of name or list order', async () => {
    const svc = new ConfigsService(await memoryDb(), { skillsDir: '/nonexistent' });
    const a = await svc.create(agentConfigInputSchema.parse(base));
    expect(a.created).toBe(true);
    const b = await svc.create(agentConfigInputSchema.parse({ ...base, name: 'renamed', toolsets: ['file', 'terminal'] }));
    expect(b.created).toBe(false);
    expect(b.config.id).toBe(a.config.id);
    const c = await svc.create(agentConfigInputSchema.parse({ ...base, model: 'other' }));
    expect(c.created).toBe(true);
    expect(await svc.list()).toHaveLength(2);
  });
});
