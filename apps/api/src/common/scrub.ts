/** Provider keys we know the names of. Any other `<PROVIDER>_API_KEY` in the environment is picked up too. */
const KEY_ENV = /_API_KEY$|^API_TOKEN$/;
/** Anthropic-style secret keys, caught even when the exact value is not known (for example an echoed, different key). */
export const SECRET_PATTERN = /sk-ant-[A-Za-z0-9_-]{8,}/g;
const REDACTED = '[redacted]';

/**
 * Removes secrets from anything that is about to be stored, streamed or exported: the exact values of the provider keys and
 * of the API token held in the environment, plus anything shaped like `sk-ant-...`.
 */
export class Scrubber {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly extra: () => Array<string | null | undefined> = () => [],
  ) {}

  /** Secret values currently known (at least 8 characters, so a short placeholder cannot blank out ordinary text). */
  secrets(): string[] {
    const fromEnv = Object.entries(this.env)
      .filter(([k]) => KEY_ENV.test(k))
      .map(([, v]) => v);
    return [...new Set([...fromEnv, ...this.extra()].filter((v): v is string => typeof v === 'string' && v.length >= 8))];
  }

  text(s: string): string {
    let out = s;
    for (const secret of this.secrets()) out = out.split(secret).join(REDACTED);
    return out.replace(SECRET_PATTERN, REDACTED);
  }

  /** Scrubs every string inside a JSON-compatible value (keys are left alone). */
  json<T>(value: T): T {
    if (typeof value === 'string') return this.text(value) as T;
    if (Array.isArray(value)) return value.map((v: unknown) => this.json(v)) as T;
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, this.json(v)])) as T;
    return value;
  }

  /** True if the text contains a known secret value or something shaped like a key. */
  leaks(s: string): boolean {
    SECRET_PATTERN.lastIndex = 0;
    return this.secrets().some((x) => s.includes(x)) || SECRET_PATTERN.test(s);
  }
}
