import { z } from 'zod';

/**
 * One line of `hermes chat --format stream-json` output (docs/spike/FINDINGS.md section 10).
 * Optional fields are the ones the spike found to be optional.
 */
const ts = { timestamp: z.number() };

export const tokensSchema = z.object({
  input: z.number(),
  output: z.number(),
  total: z.number(),
  cache_read: z.number(),
  cache_write: z.number(),
});
export type Tokens = z.infer<typeof tokensSchema>;

export const streamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('system'), subtype: z.string(), model: z.string(), session_id: z.string(), ...ts }),
  z.object({ type: z.literal('text'), text: z.string(), ...ts }),
  z.object({
    type: z.literal('tool_use'),
    name: z.string(),
    tool_call_id: z.string().optional(),
    input: z.record(z.unknown()).optional(),
    ...ts,
  }),
  z.object({
    type: z.literal('tool_result'),
    name: z.string(),
    tool_call_id: z.string().optional(),
    output: z.string(),
    duration_ms: z.number(),
    is_error: z.boolean(),
    ...ts,
  }),
  z.object({
    type: z.literal('result'),
    session_id: z.string(),
    exit_code: z.number().int(),
    text: z.string(),
    tokens: tokensSchema,
    duration_ms: z.number(),
    error: z.string().nullish(),
    replay_gap: z.unknown().optional(),
    ...ts,
  }),
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;
export type ResultEvent = Extract<StreamEvent, { type: 'result' }>;

/** Events the runner stores: the stream, plus a synthetic `prompt` event at the start of each step. */
export type StoredEventType = StreamEvent['type'] | 'prompt';
