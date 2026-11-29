import { z } from 'zod';
import { ADAPTERS } from './constants';

const slug = /^[a-z0-9][a-z0-9_-]*$/;

// ---- scorers (PLAN section 6) ----
const normalizeSchema = z
  .object({
    caseSensitive: z.boolean().default(false),
    collapseWhitespace: z.boolean().default(true),
    /** Compare numbers by value: "1,234.50" equals "1234.5". */
    numbers: z.boolean().default(false),
  })
  .default({});

const weight = z.number().positive().default(1);

export const trajectoryCheckSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tool_called'), name: z.string().min(1) }),
  z.object({ kind: z.literal('tool_not_called'), name: z.string().min(1) }),
  /** The agent opened a skill with `skill_view` (FINDINGS: that is how Hermes loads a skill body). */
  z.object({ kind: z.literal('skill_loaded'), name: z.string().min(1) }),
  z.object({ kind: z.literal('max_tool_calls'), max: z.number().int().min(0) }),
  z.object({ kind: z.literal('no_tool_errors') }),
]);
export type TrajectoryCheck = z.infer<typeof trajectoryCheckSchema>;

export const scorerSpecSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('exact'), expected: z.string(), normalize: normalizeSchema, weight }),
  z.object({ type: z.literal('contains'), expected: z.string(), normalize: normalizeSchema, weight }),
  z.object({ type: z.literal('regex'), pattern: z.string(), flags: z.string().optional(), weight }),
  z.object({
    type: z.literal('json_match'),
    /** Field path (dots for nesting, e.g. "customer.name") to expected value. Extra fields in the answer are ignored. */
    expected: z.record(z.unknown()).refine((v) => Object.keys(v).length > 0, 'at least one field'),
    weight,
  }),
  z.object({
    type: z.literal('file'),
    path: z.string().min(1),
    check: z.enum(['exists', 'not_exists', 'equals', 'contains', 'regex']),
    expected: z.string().optional(),
    pattern: z.string().optional(),
    normalize: normalizeSchema,
    weight,
  }),
  z.object({ type: z.literal('command'), command: z.string().min(1), timeoutSec: z.number().positive().default(60), weight }),
  z.object({ type: z.literal('trajectory'), checks: z.array(trajectoryCheckSchema).min(1), weight }),
  z.object({
    type: z.literal('llm_judge'),
    rubric: z.string().min(1),
    /** Score at or above which the judge scorer counts as passed. Default: the task's passThreshold. */
    passThreshold: z.number().min(0).max(1).optional(),
    weight,
  }),
]);
export type ScorerSpec = z.infer<typeof scorerSpecSchema>;

// ---- tasks.yaml (PLAN section 4) ----
export const taskSchema = z.object({
  key: z.string().regex(slug),
  category: z.string().min(1),
  steps: z.array(z.object({ prompt: z.string().min(1) })).min(1),
  workspaceFixture: z.string().min(1).optional(),
  /** Fixture files (paths relative to the fixture) restored from the frozen copy before `command` scorers run, so the agent cannot edit the checks. */
  checkFiles: z.array(z.string().min(1)).default([]),
  scorers: z.array(scorerSpecSchema).min(1),
  passThreshold: z.number().min(0).max(1).default(1),
  timeoutSec: z.number().positive().default(300),
  maxTurns: z.number().int().positive().default(30),
});
export type TaskSpec = z.infer<typeof taskSchema>;

export const taskSetFileSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().default(''),
    tasks: z.array(taskSchema).min(1),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.tasks.forEach((t, i) => {
      if (seen.has(t.key)) ctx.addIssue({ code: 'custom', path: ['tasks', i, 'key'], message: `duplicate task key "${t.key}"` });
      seen.add(t.key);
    });
  });
export type TaskSetFile = z.infer<typeof taskSetFileSchema>;

// ---- agent configuration ----
export const agentConfigInputSchema = z
  .object({
    name: z.string().min(1).max(80),
    /** Part of the configuration's identity: two otherwise identical configurations with different labels are different arms (A/A runs). */
    label: z.string().max(40).default(''),
    model: z.string().min(1),
    provider: z.string().min(1).default('anthropic'),
    toolsets: z.array(z.string().regex(/^[a-z_]+$/)).min(1, 'at least one toolset is required (Hermes fails without -t)'),
    skills: z.array(z.string().regex(slug)).default([]),
    memory: z
      .object({
        enabled: z.boolean().default(false),
        seedMemoryMd: z.string().max(2200).optional(),
        seedUserMd: z.string().max(1375).optional(),
      })
      .default({}),
    maxTurns: z.number().int().min(1).max(500).default(30),
  })
  .superRefine((v, ctx) => {
    if (v.skills.length > 0 && !v.toolsets.includes('skills'))
      ctx.addIssue({ code: 'custom', path: ['toolsets'], message: 'configurations with skills must include the "skills" toolset' });
    if (!v.memory.enabled && (v.memory.seedMemoryMd || v.memory.seedUserMd))
      ctx.addIssue({ code: 'custom', path: ['memory'], message: 'memory seeds require memory.enabled = true' });
  });
export type AgentConfigInput = z.infer<typeof agentConfigInputSchema>;

// ---- experiment ----
export const experimentInputSchema = z
  .object({
    name: z.string().min(1).max(120),
    taskSetId: z.string().uuid(),
    baselineConfigId: z.string().uuid(),
    /** The configurations compared against the baseline. The baseline is added automatically. */
    configIds: z.array(z.string().uuid()).min(1),
    repeats: z.number().int().min(1).max(50).default(5),
    concurrency: z.number().int().min(1).max(8).default(2),
    budgetUsd: z.number().min(0).default(10),
    seed: z.number().int().default(1),
    /** Which agent harness runs the trials. Omitted: the server default (ADAPTER env). */
    adapter: z.enum(ADAPTERS).optional(),
  })
  .superRefine((v, ctx) => {
    if (new Set(v.configIds).size !== v.configIds.length)
      ctx.addIssue({ code: 'custom', path: ['configIds'], message: 'duplicate configuration ids' });
    if (v.configIds.includes(v.baselineConfigId))
      ctx.addIssue({ code: 'custom', path: ['configIds'], message: 'configIds must not include the baseline' });
  });
export type ExperimentInput = z.infer<typeof experimentInputSchema>;

export const startBodySchema = z.object({ confirm: z.boolean().default(false) });
export const resumeBodySchema = z.object({ budgetUsd: z.number().min(0).optional() });

export const comparisonQuerySchema = z.object({
  baseline: z.string().uuid().optional(),
  metric: z.string().optional(),
  category: z.string().optional(),
  /** `0` leaves out the per-category breakdown (cheaper; used by the experiment list). */
  categories: z.enum(['0', '1']).optional(),
});
