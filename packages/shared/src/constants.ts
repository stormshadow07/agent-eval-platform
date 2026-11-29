/** Trial lifecycle (PLAN section 4). `scored` covers both passes and agent failures. */
export const TRIAL_STATUSES = ['pending', 'running', 'scored', 'infra_error', 'cancelled'] as const;
export type TrialStatus = (typeof TRIAL_STATUSES)[number];

export const EXPERIMENT_STATUSES = ['draft', 'running', 'paused', 'completed', 'cancelled'] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];

/** Why a trial ended without a clean pass. `infra_*` kinds mean the trial is excluded from statistics. */
export const ERROR_KINDS = [
  'wrong_answer',
  'turn_budget',
  'timeout',
  'agent_error',
  'infra_no_tokens',
  'infra_timeout',
  'infra_spawn',
  'infra_judge',
  'infra_provider',
] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

export const SCORER_TYPES = ['exact', 'contains', 'regex', 'json_match', 'file', 'command', 'trajectory', 'llm_judge'] as const;
export type ScorerType = (typeof SCORER_TYPES)[number];

export const ADAPTERS = ['mock', 'hermes'] as const;
export type AdapterName = (typeof ADAPTERS)[number];
