<script setup lang="ts">
import { computed } from 'vue';
import type { ComparisonConfigSummary, MetricComparisonRow } from '@evals/shared';
import { fmtMetric, fmtP, pct, verdictBadge, verdictLabel, verdictStripe, verdictText } from '../format';

/**
 * The answer of the page: the two pass rates, the difference, and the verdict word, large; the full sentence below.
 * `baseline` and `other` are the two configurations' summaries on the primary metric.
 */
const props = defineProps<{
  row: MetricComparisonRow;
  baseline?: ComparisonConfigSummary;
  other?: ComparisonConfigSummary;
  /** Fully correct runs per configuration, shown under each pass rate. */
  passes?: Record<string, number>;
  /** Runs that opened a skill pack, per configuration that has skills. */
  skills?: Record<string, { scored: number; opened: number }>;
  /** Model id per configuration id. */
  models?: Record<string, string>;
}>();
const v = computed(() => props.row.verdict);
const label = computed(() => (v.value ? verdictLabel[v.value] : 'Exploratory: no verdict'));
const badge = computed(() => (v.value ? verdictBadge[v.value] : 'bg-slate-500 text-white border-slate-500'));
const stripe = computed(() => (v.value ? verdictStripe[v.value] : 'border-l-slate-300'));
const tone = computed(() => (v.value ? verdictText[v.value] : 'text-slate-700'));
const sens = computed(() => props.row.sensitivity);

/** The same three numbers as the stats line, said in plain words. */
const plain = computed(() => {
  const r = props.row;
  const base = props.baseline?.name ?? 'the baseline';
  const up = r.perTask.filter((t) => (t.difference ?? 0) > 0).length;
  const down = r.perTask.filter((t) => (t.difference ?? 0) < 0).length;
  const changed = `${r.nonZeroTasks} of ${r.pairedTasks} tasks gave a different result: ${up} in favour of ${r.name}, ${down} in favour of ${base}.`;
  let luck: string;
  if (r.pAdjusted === null) luck = 'Too few tasks changed to tell. The platform needs at least 6 before it decides.';
  else if (r.pAdjusted < 0.001)
    luck = 'If the two setups were really equal, a gap this big would come up less than once in 1,000 tries. So it is not luck.';
  else {
    const n = Math.max(1, Math.round(r.pAdjusted * 100));
    luck = `If the two setups were really equal, a gap this big would come up about ${n} times in 100 tries. ${
      r.pAdjusted < 0.05
        ? 'That is under the 5 in 100 the platform allows.'
        : 'The platform only trusts it under 5 in 100, so luck is still possible.'
    }`;
  }
  let size = 'There are too few tasks to estimate a range.';
  if (r.lo !== null && r.hi !== null) {
    const range = `${fmtMetric('fraction', r.lo, true)} and ${fmtMetric('fraction', r.hi, true)}`;
    size =
      r.lo > 0
        ? `The real gain is most likely between ${range}. Even the low end is above zero.`
        : r.hi < 0
          ? `The real change is most likely between ${range}. Even the best case is below zero.`
          : `The real change is most likely between ${range}. That range includes zero, so "no difference" is still possible.`;
  }
  return [
    { q: 'How many tasks changed?', a: changed },
    { q: 'Could it be luck?', a: luck },
    { q: 'How big is the effect?', a: size },
  ];
});
</script>

<template>
  <div class="card border-l-[6px]" :class="stripe" data-testid="verdict">
    <div class="flex flex-wrap items-center gap-x-10 gap-y-4">
      <div v-if="baseline && other" class="flex items-end gap-5">
        <div>
          <p class="num text-4xl font-semibold text-slate-500">{{ pct(baseline.estimate, 1) }}</p>
          <p v-if="passes" class="num mt-1 text-sm text-slate-600">{{ passes[baseline.configId] }} of {{ baseline.usedTrials }} runs</p>
          <p v-if="skills?.[baseline.configId]" class="num mt-0.5 text-xs font-medium text-indigo-700">
            opened the skill in {{ skills?.[baseline.configId]?.opened }} of {{ skills?.[baseline.configId]?.scored }}
          </p>
          <p class="mt-0.5 text-xs text-slate-500">
            {{ baseline.name }}<span v-if="models?.[baseline.configId]" class="text-indigo-700"> · {{ models[baseline.configId] }}</span>
            <span class="text-slate-400">(baseline)</span>
          </p>
        </div>
        <p class="pb-6 text-2xl text-slate-300" aria-hidden="true">&rarr;</p>
        <div>
          <p class="num text-4xl font-semibold text-slate-900">{{ pct(other.estimate, 1) }}</p>
          <p v-if="passes" class="num mt-1 text-sm text-slate-600">{{ passes[other.configId] }} of {{ other.usedTrials }} runs</p>
          <p v-if="skills?.[other.configId]" class="num mt-0.5 text-xs font-medium text-indigo-700">
            opened the skill in {{ skills?.[other.configId]?.opened }} of {{ skills?.[other.configId]?.scored }}
          </p>
          <p class="mt-0.5 text-xs text-slate-500">
            {{ other.name }}<span v-if="models?.[other.configId]" class="text-indigo-700"> · {{ models[other.configId] }}</span>
          </p>
        </div>
      </div>
      <div>
        <p class="flex flex-wrap items-center gap-3">
          <span class="chip !px-3 !py-1 !text-sm uppercase tracking-wide" :class="badge">{{ label }}</span>
          <span v-if="row.effect !== null" class="num text-3xl font-semibold" :class="tone">{{
            fmtMetric('fraction', row.effect, true)
          }}</span>
        </p>
        <p v-if="row.lo !== null && row.hi !== null" class="num mt-1 text-sm text-slate-600">
          95% CI {{ fmtMetric('fraction', row.lo, true) }} to {{ fmtMetric('fraction', row.hi, true) }}
          <template v-if="row.pAdjusted !== null">
            · p {{ fmtP(row.pAdjusted).startsWith('<') ? '' : '= ' }}{{ fmtP(row.pAdjusted) }}</template
          >
          · {{ row.nonZeroTasks }} of {{ row.pairedTasks }} tasks differ
        </p>
        <p v-else class="num mt-1 text-sm text-slate-600">{{ row.nonZeroTasks }} of {{ row.pairedTasks }} tasks differ</p>
      </div>
    </div>
    <dl class="mt-4 grid gap-3 border-t border-slate-100 pt-4 md:grid-cols-3">
      <div v-for="p in plain" :key="p.q" class="rounded-lg bg-slate-50 px-3 py-2.5">
        <dt class="text-xs font-semibold uppercase tracking-wide text-slate-500">{{ p.q }}</dt>
        <dd class="mt-1 text-sm leading-relaxed text-slate-800">{{ p.a }}</dd>
      </div>
    </dl>
    <p class="mt-3 text-sm leading-relaxed text-slate-500">{{ row.summary }}</p>
    <p v-if="sens && sens.verdict !== row.verdict" class="mt-1 text-sm text-slate-600">
      Sensitivity: if every trial excluded as an infrastructure error had been a failure, the verdict would be "{{
        verdictLabel[sens.verdict]
      }}".
    </p>
    <p v-if="row.tasksOnlyInBaseline || row.tasksOnlyInOther" class="mt-1 text-sm text-slate-600">
      {{ row.tasksOnlyInBaseline + row.tasksOnlyInOther }} task(s) were left out of the pairing because one configuration has no scored
      trial for them.
    </p>
  </div>
</template>
