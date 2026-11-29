<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import type { ComparisonResponse } from '@evals/shared';
import { api, type ExperimentSummary } from '../api';
import MockBadge from '../components/MockBadge.vue';
import { fmtMetric, pct, verdictBadge, verdictLabel, verdictStripe, verdictText, when } from '../format';

const experiments = ref<ExperimentSummary[]>([]);
const headlines = ref<Record<string, ComparisonResponse['metrics'][number] | undefined>>({});
const error = ref<string | null>(null);
const loaded = ref(false);

onMounted(async () => {
  try {
    experiments.value = await api.experiments();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loaded.value = true;
  }
  // Headline verdict per experiment: the primary metric only, without the per-category breakdown (cheaper).
  await Promise.all(
    experiments.value
      .filter((e) => e.counts.scored > 0)
      .map(async (e) => {
        try {
          const c = await api.comparison(e.id, { metric: 'pass_rate', categories: '0' });
          headlines.value = { ...headlines.value, [e.id]: c.metrics[0] };
        } catch {
          /* the list still works without a headline */
        }
      }),
  );
});
const stripeOf = (id: string) => {
  const v = headlines.value[id]?.comparisons[0]?.verdict;
  return v ? verdictStripe[v] : 'border-l-slate-200';
};
/** The baseline is the one configuration that is not on the "other" side of any comparison. */
const baseOf = (id: string) => {
  const m = headlines.value[id];
  return m?.configs.find((c) => !m.comparisons.some((x) => x.configId === c.configId));
};
const rateOf = (id: string, configId: string) => headlines.value[id]?.configs.find((c) => c.configId === configId)?.estimate;
/**
 * The list is grouped by the first words of the experiment name, so the results are read first. A name that starts with
 * "Experiment <n>" is a result, "Earlier run" is kept for the record, "Demo" is the simulated agent; anything else
 * (an experiment the viewer created) goes on top.
 */
const GROUPS = [
  { key: 'new', title: 'Your experiments', note: 'Experiments created on this machine.', test: (_n: string) => false },
  {
    key: 'results',
    title: 'Results',
    note: 'The three experiments of record, each run once on the same 22 tasks. Experiment 2 is the main result.',
    test: (n: string) => /^Experiment \d/.test(n),
  },
  {
    key: 'earlier',
    title: 'How I got there',
    note: 'Kept for the record: the pilot that chose the tasks, and a first attempt whose result was inflated by unfair prompts and was replaced.',
    test: (n: string) => n.startsWith('Earlier run'),
  },
  {
    key: 'demo',
    title: 'Try it yourself',
    note: 'A simulated agent: free, no API key, no model called.',
    test: (n: string) => n.startsWith('Demo'),
  },
];
const grouped = computed(() => {
  const rest = experiments.value.filter((e) => !GROUPS.some((g) => g.test(e.name)));
  return GROUPS.map((g) => ({
    ...g,
    items:
      g.key === 'new'
        ? rest
        : experiments.value
            .filter((e) => g.test(e.name))
            .sort((a, b) => (g.key === 'earlier' ? a.createdAt.localeCompare(b.createdAt) : a.name.localeCompare(b.name))),
  })).filter((g) => g.items.length);
});
const done = (e: ExperimentSummary) => e.counts.scored + e.counts.infra_error + e.counts.cancelled;
</script>

<template>
  <div class="mb-6 flex items-end justify-between">
    <div>
      <h1 class="text-3xl font-semibold">Experiments</h1>
      <p class="mt-1 text-sm text-slate-600">
        An experiment runs the same tasks under two or more agent setups and says which is better, and how sure it is.
      </p>
    </div>
    <RouterLink to="/experiments/new" class="btn" data-testid="new-experiment">New experiment</RouterLink>
  </div>
  <p v-if="error" class="text-red-700">{{ error }}</p>
  <p v-else-if="loaded && experiments.length === 0" class="text-slate-600">
    No experiments yet. Create one, or import an export through the API (see the README).
  </p>
  <div class="space-y-10" data-testid="experiment-list">
    <section v-for="g in grouped" :key="g.key">
      <h2 class="text-xl font-semibold">{{ g.title }}</h2>
      <p class="mb-4 mt-1 text-sm text-slate-600">{{ g.note }}</p>
      <ul class="space-y-4">
        <li
          v-for="e in g.items"
          :key="e.id"
          class="card border-l-[6px] transition hover:shadow-md"
          :class="[stripeOf(e.id), g.key === 'earlier' ? '!py-4 opacity-90' : '']"
        >
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <RouterLink :to="'/experiments/' + e.id" class="text-lg font-semibold text-slate-900 hover:text-indigo-700">{{
              e.name
            }}</RouterLink>
            <MockBadge :adapter="e.adapter" />
            <span v-if="e.status !== 'completed'" class="chip border-slate-300 bg-slate-100 text-slate-700">{{ e.status }}</span>
          </div>
          <p class="num mt-1 text-xs text-slate-500">
            {{ when(e.createdAt) }} · {{ done(e) }} / {{ e.counts.total }} trials · {{ e.counts.passed }} passed ·
            <span :class="e.counts.infra_error ? 'font-medium text-red-700' : ''">{{ e.counts.infra_error }} infrastructure errors</span>
            <template v-if="e.counts.running || e.counts.pending">
              · {{ e.counts.running }} running, {{ e.counts.pending }} pending</template
            >
          </p>
          <div v-if="headlines[e.id]" class="mt-4 space-y-3">
            <div v-for="row in headlines[e.id]!.comparisons" :key="row.configId">
              <p class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span class="chip self-center uppercase tracking-wide" :class="verdictBadge[row.verdict ?? 'not_enough_data']">{{
                  verdictLabel[row.verdict ?? 'not_enough_data']
                }}</span>
                <span v-if="row.effect !== null" class="num text-xl font-semibold" :class="verdictText[row.verdict ?? 'not_enough_data']">{{
                  fmtMetric('fraction', row.effect, true)
                }}</span>
                <span class="num text-sm text-slate-600">
                  {{ baseOf(e.id)?.name }} {{ pct(baseOf(e.id)?.estimate, 1) }} &rarr; {{ row.name }}
                  {{ pct(rateOf(e.id, row.configId), 1) }}
                </span>
              </p>
              <p v-if="g.key !== 'earlier'" class="mt-1 text-sm leading-relaxed text-slate-600">{{ row.summary }}</p>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
