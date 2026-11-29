import { StreamEvent, streamEventSchema } from '@evals/shared';

export type ParsedLine = { kind: 'event'; event: StreamEvent } | { kind: 'other'; line: string };

/**
 * Parses one line of `hermes chat --format stream-json` output. Blank lines give null. Anything that is not a
 * valid known event (non-JSON noise, a future event type) comes back as `other`, so the caller can keep it in the
 * trial's stderr instead of silently dropping or crashing on it.
 */
export function parseStreamLine(line: string): ParsedLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = streamEventSchema.safeParse(JSON.parse(trimmed));
    if (parsed.success) return { kind: 'event', event: parsed.data };
  } catch {
    // fall through: not JSON
  }
  return { kind: 'other', line: trimmed };
}
