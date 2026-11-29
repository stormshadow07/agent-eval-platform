import { seedFrom } from '../common/prng';
import type { AttemptContext } from './adapter';

/**
 * The mock agent's "skill level". It exists so that experiments on the mock adapter have real effects for the
 * statistics (M6) to detect: skills help skill tasks, memory helps memory tasks, the toolset matters for file
 * tasks, and the model name shifts everything a little. These numbers are invented for the mock only and say
 * nothing about Hermes or any model.
 */
export function passProbability(task: AttemptContext['task'], config: AttemptContext['config']): number {
  // Per-task difficulty in [0.35, 0.75], stable for a task key.
  const difficulty = 0.35 + 0.4 * (seedFrom('difficulty', task.key) / 4294967296);
  const hasSkills = config.skills.length > 0 && config.toolsets.includes('skills');
  const hasMemory = config.memory.enabled && Boolean(config.memory.seedMemoryMd ?? config.memory.seedUserMd);
  const modelShift = /opus|large/i.test(config.model) ? 0.1 : /mini|small|lite/i.test(config.model) ? -0.1 : 0;

  let p: number;
  switch (task.category) {
    case 'skill':
      p = hasSkills ? 0.9 : 0.1;
      break;
    case 'memory':
    case 'memory_write':
      p = hasMemory ? 0.85 : 0.15;
      break;
    case 'file':
      p = config.toolsets.includes('terminal') ? difficulty + 0.15 : 0.05;
      break;
    // The catalog demo categories: the rulebook skill covers all of them.
    case 'ages':
    case 'schedules':
    case 'prices':
    case 'programs':
    case 'provider':
      p = difficulty + (hasSkills ? 0.4 : 0);
      break;
    default:
      p = difficulty + 0.15;
  }
  return Math.min(0.98, Math.max(0.02, p + modelShift));
}
