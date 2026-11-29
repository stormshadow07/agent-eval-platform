<script setup lang="ts">
import { computed } from 'vue';
import type { TrialDetail } from '../api';
import { secs, usd } from '../format';

/** Everything about one run: verdict, each scorer's reason, the event timeline, tokens, cost, config snapshot, stderr. */
const props = defineProps<{ detail: TrialDetail }>();

const t = computed(() => props.detail.trial);
const verdict = computed(() => {
  if (t.value.status === 'scored')
    return t.value.passed
      ? { text: 'Passed', cls: 'border-l-emerald-500 text-emerald-900' }
      : { text: 'Failed', cls: 'border-l-rose-500 text-rose-900' };
  if (t.value.status === 'infra_error')
    return { text: 'Infrastructure error (excluded from scores)', cls: 'border-l-amber-400 text-amber-900' };
  return { text: t.value.status, cls: 'border-l-slate-300 text-slate-800' };
});
/**
 * Tool output as a person would read it. Hermes file tools return JSON whose text sits in one string field with
 * escaped newlines; show that text. Anything else is shown as it is.
 */
function readable(output: unknown): string {
  if (typeof output !== 'string') return JSON.stringify(output, null, 2);
  try {
    const o = JSON.parse(output) as Record<string, unknown>;
    if (o && typeof o === 'object') {
      for (const k of ['content', 'matches_text', 'output', 'stdout']) if (typeof o[k] === 'string' && o[k]) return o[k] as string;
      return JSON.stringify(o, null, 2);
    }
  } catch {
    /* not JSON */
  }
  return output;
}
const firstLine = (s: string) => {
  const l = s.split('\n').find((x) => x.trim()) ?? '';
  return l.trim().slice(0, 110) + (l.trim().length > 110 ? '...' : '');
};
const lineCount = (s: string) => s.split('\n').length;
const isSkill = (p: Record<string, unknown>) => p.name === 'skill_view';
const pretty = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const text = (p: Record<string, unknown>) => String(p.text ?? '').trim();
const stats = computed((): Array<[string, string]> => [
  ['cost', t.value.adapter === 'mock' ? 'n/a (simulated)' : usd(t.value.costUsd)],
  ['duration', secs(t.value.durationMs)],
  ['tool calls', String(t.value.toolCallCount ?? 'n/a')],
  ['input tokens', String(t.value.tokensIn ?? 'n/a')],
  ['output tokens', String(t.value.tokensOut ?? 'n/a')],
  ['cache read', String(t.value.cacheReadTokens ?? 'n/a')],
  ['cache write', String(t.value.cacheWriteTokens ?? 'n/a')],
  ['exit code', String(t.value.exitCode ?? 'n/a')],
]);
</script>

<template>
  <article class="space-y-5" data-testid="trial-panel">
    <div class="card border-l-[6px]" :class="verdict.cls">
      <p class="flex flex-wrap items-baseline gap-3">
        <span class="text-2xl font-semibold">{{ verdict.text }}</span>
        <span v-if="t.status === 'scored'" class="num text-lg">score {{ t.score?.toFixed(2) }}</span>
        <span v-if="t.adapter === 'mock'" class="chip border-amber-300 bg-amber-100 text-amber-900">MOCK</span>
      </p>
      <p v-if="t.errorKind" class="mt-1 text-sm">
        Kind: {{ t.errorKind }}<template v-if="t.errorMessage"> - {{ t.errorMessage }}</template>
      </p>
      <p class="mt-1 text-sm opacity-80">
        {{ detail.task?.key }} / repeat {{ t.repeatIndex + 1 }} / {{ t.configSnapshot.name }} / attempt {{ t.attempt }}
      </p>
    </div>

    <section>
      <h3 class="card-title">Why: scorer results</h3>
      <ul class="space-y-2" data-testid="scorers">
        <li
          v-for="s in detail.scoreResults"
          :key="s.id"
          class="card border-l-[6px] !py-3"
          :class="s.passed ? 'border-l-emerald-500' : 'border-l-rose-500'"
        >
          <p class="flex flex-wrap items-center gap-2 text-xs">
            <span
              class="chip uppercase"
              :class="s.passed ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-rose-600 bg-rose-600 text-white'"
              >{{ s.passed ? 'pass' : 'fail' }}</span
            >
            <code class="rounded bg-slate-100 px-1.5 py-0.5">{{ s.scorerType }}</code>
            <span class="num text-slate-500">score {{ s.score.toFixed(2) }}</span>
          </p>
          <p class="mt-2 text-base font-medium leading-snug text-slate-900">{{ s.reason }}</p>
          <details v-if="s.details" class="mt-1 text-xs text-slate-600">
            <summary class="cursor-pointer">details</summary>
            <pre class="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2">{{ pretty(s.details) }}</pre>
          </details>
        </li>
        <li v-if="!detail.scoreResults.length" class="text-sm text-slate-500">No scorer results (the trial was not scored).</li>
      </ul>
    </section>

    <section v-if="t.finalText !== null">
      <h3 class="card-title">Final answer</h3>
      <pre class="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-900 p-3 text-sm text-slate-100">{{
        t.finalText
      }}</pre>
    </section>

    <section>
      <h3 class="card-title">Timeline: what the agent did</h3>
      <ol class="space-y-2 border-l-2 border-slate-200 pl-4" data-testid="timeline">
        <li
          v-for="e in detail.events.filter((x) => x.type !== 'system')"
          :key="e.seq"
          class="rounded-lg border p-3 text-sm"
          :class="
            e.type === 'prompt'
              ? 'border-sky-200 bg-sky-50'
              : e.type === 'tool_result' && e.payload.is_error
                ? 'border-red-300 bg-red-50'
                : e.type === 'tool_use' && isSkill(e.payload)
                  ? 'border-indigo-300 bg-indigo-50'
                  : 'border-slate-200 bg-white'
          "
        >
          <template v-if="e.type === 'prompt'">
            <p class="text-xs font-semibold uppercase tracking-wide text-sky-800">Prompt (step {{ e.stepIndex + 1 }})</p>
            <pre class="mt-1 whitespace-pre-wrap font-sans">{{ text(e.payload) }}</pre>
          </template>
          <template v-else-if="e.type === 'text'">
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">Agent text</p>
            <pre class="mt-1 whitespace-pre-wrap">{{ text(e.payload) }}</pre>
          </template>
          <template v-else-if="e.type === 'tool_use'">
            <p class="text-xs font-semibold uppercase tracking-wide" :class="isSkill(e.payload) ? 'text-indigo-800' : 'text-violet-800'">
              Tool call: {{ e.payload.name }}
              <span v-if="isSkill(e.payload)" class="chip ml-2 border-indigo-600 bg-indigo-600 normal-case text-white"
                >opened the skill</span
              >
            </p>
            <pre v-if="e.payload.input" class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs">{{
              pretty(e.payload.input)
            }}</pre>
          </template>
          <template v-else-if="e.type === 'tool_result'">
            <details>
              <summary class="cursor-pointer">
                <span
                  class="text-xs font-semibold uppercase tracking-wide"
                  :class="e.payload.is_error ? 'text-red-800' : 'text-violet-800'"
                >
                  Tool result: {{ e.payload.name }}{{ e.payload.is_error ? ' (error)' : '' }}
                </span>
                <span class="num ml-2 text-xs text-slate-500"
                  >{{ e.payload.duration_ms }} ms · {{ lineCount(readable(e.payload.output)) }} lines</span
                >
                <span class="ml-2 text-xs text-slate-600">{{ firstLine(readable(e.payload.output)) }}</span>
              </summary>
              <pre class="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs">{{
                readable(e.payload.output)
              }}</pre>
            </details>
          </template>
          <template v-else-if="e.type === 'result'">
            <p class="text-xs font-semibold uppercase tracking-wide text-emerald-800">Final result - exit code {{ e.payload.exit_code }}</p>
            <pre v-if="e.payload.error" class="whitespace-pre-wrap text-red-800">{{ e.payload.error }}</pre>
          </template>
          <template v-else>
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-400">{{ e.type }}</p>
          </template>
        </li>
      </ol>
    </section>

    <section>
      <h3 class="card-title">Tokens, cost, time</h3>
      <dl class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div v-for="[label, v] in stats" :key="label" class="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <dt class="text-xs text-slate-500">{{ label }}</dt>
          <dd class="num text-base font-semibold">{{ v }}</dd>
        </div>
      </dl>
      <p v-if="t.hermesVersion" class="mt-2 break-all text-xs text-slate-500">harness: {{ t.hermesVersion }}</p>
      <p v-if="t.sessionId" class="break-all text-xs text-slate-500">session: {{ t.sessionId }}</p>
    </section>

    <details class="card !py-3 text-sm">
      <summary class="cursor-pointer font-semibold">Configuration snapshot</summary>
      <pre class="mt-1 max-h-72 overflow-auto whitespace-pre-wrap text-xs">{{ pretty(t.configSnapshot) }}</pre>
    </details>
    <details v-if="t.stderr" class="card !py-3 text-sm">
      <summary class="cursor-pointer font-semibold">Raw stderr</summary>
      <pre class="mt-1 max-h-72 overflow-auto whitespace-pre-wrap text-xs">{{ t.stderr }}</pre>
    </details>
  </article>
</template>
