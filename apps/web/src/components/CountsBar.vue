<script setup lang="ts">
import { computed } from 'vue';
import type { TrialCounts } from '@evals/shared';

const props = defineProps<{ counts: TrialCounts }>();
const done = computed(() => props.counts.scored + props.counts.infra_error + props.counts.cancelled);
const pct = computed(() => (props.counts.total ? Math.round((done.value / props.counts.total) * 100) : 0));
const excluded = computed(() => props.counts.infra_error + props.counts.cancelled + props.counts.pending + props.counts.running);
</script>

<template>
  <div data-testid="counts">
    <div class="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
      <div class="h-full rounded-full bg-indigo-500 transition-all" :style="{ width: pct + '%' }" />
    </div>
    <p class="num mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-700">
      <span>{{ done }} / {{ counts.total }} trials ({{ pct }}%)</span>
      <span>{{ counts.scored }} scored ({{ counts.passed }} passed)</span>
      <span v-if="counts.running">{{ counts.running }} running</span>
      <span v-if="counts.pending">{{ counts.pending }} pending</span>
      <span
        :class="counts.infra_error ? 'font-medium text-red-700' : ''"
        title="Infrastructure errors are excluded from every score and shown here, never counted as agent failures."
      >
        {{ counts.infra_error }} infrastructure errors
      </span>
      <span v-if="counts.cancelled">{{ counts.cancelled }} cancelled</span>
      <span class="text-slate-500">{{ excluded }} trials excluded from the analysis so far</span>
    </p>
  </div>
</template>
