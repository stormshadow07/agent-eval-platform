import { InfraScoringError } from './scoring';

export interface JudgeRequest {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}
export interface JudgeReply {
  text: string;
  usage?: { input: number; output: number };
}

/** A hosted model that grades answers. One implementation for now (Anthropic); the interface keeps the scorer provider-neutral. */
export interface JudgeProvider {
  complete(req: JudgeRequest): Promise<JudgeReply>;
}
export const JUDGE_PROVIDER = Symbol('JUDGE_PROVIDER');

type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

/** Anthropic Messages API over HTTPS, temperature 0. Never logs the key. */
export class AnthropicJudgeProvider implements JudgeProvider {
  constructor(
    private readonly getKey: () => string | undefined = () => process.env.ANTHROPIC_API_KEY,
    private readonly fetchFn: FetchFn = fetch as unknown as FetchFn,
    /** Waits between retries of 429 and 5xx answers, in ms. */
    private readonly retryDelaysMs: number[] = [1000, 3000],
    private readonly timeoutMs = 60_000,
    /** Some models reject `temperature`; when the API says so the call is repeated without it (and remembered). */
    private sendTemperature = true,
  ) {}

  async complete(req: JudgeRequest): Promise<JudgeReply> {
    const key = this.getKey();
    if (!key) throw new InfraScoringError('The judge needs ANTHROPIC_API_KEY, which is not set');
    let lastError = '';
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, this.retryDelaysMs[attempt - 1]));
      try {
        const res = await this.fetchFn('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model: req.model,
            max_tokens: req.maxTokens,
            ...(this.sendTemperature ? { temperature: 0 } : {}),
            system: req.system,
            messages: [{ role: 'user', content: req.user }],
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const body = await res.text();
        if (res.ok) {
          const json = JSON.parse(body) as {
            content?: Array<{ type: string; text?: string }>;
            usage?: { input_tokens?: number; output_tokens?: number };
          };
          const text = (json.content ?? [])
            .filter((c) => c.type === 'text')
            .map((c) => c.text ?? '')
            .join('');
          return { text, usage: json.usage ? { input: json.usage.input_tokens ?? 0, output: json.usage.output_tokens ?? 0 } : undefined };
        }
        lastError = `HTTP ${res.status}: ${body.slice(0, 200)}`;
        if (res.status === 400 && this.sendTemperature && /temperature/i.test(body)) {
          this.sendTemperature = false;
          attempt--; // try again at once, without temperature
          continue;
        }
        if (res.status !== 429 && res.status < 500) break; // 4xx other than 429 will not get better
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
    }
    throw new InfraScoringError(`Judge call failed: ${lastError.split(key).join('[redacted]')}`);
  }
}
