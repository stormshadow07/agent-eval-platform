<script setup lang="ts">
import { computed } from 'vue';
import type { ComparisonConfigSummary, MetricResult } from '@evals/shared';
import { fmtLevel, pct } from '../format';

/** One row per configuration: pass rate with its interval, mean cost, duration and tool calls, and trial counts. */
const props = defineProps<{ metrics: MetricResult[]; baselineConfigId: string; adapter: string }>();
const SIM = 'n/a (simulated)';

const metric = (key: string) => props.metrics.find((m) => m.key === key);
const rows = computed(() => {
  const pass = metric('pass_rate');
  return (pass?.configs ?? []).map((c: ComparisonConfigSummary) => {
    const get = (key: string) => metric(key)?.configs.find((x) => x.configId === c.configId);
    const level = (key: string) => {
      const m = metric(key);
      return m ? fmtLevel(m.unit, get(key)?.estimate) : 'n/a';
    };
    return {
      c,
      interval:
        c.lo === null || c.hi === null
          ? 'no interval'
          : c.hi - c.lo < 1e-9
            ? 'no variation between tasks'
            : pct(c.lo, 1) + ' to ' + pct(c.hi, 1),
      cost: props.adapter === 'mock' ? SIM : level('cost_usd'),
      duration: level('duration_ms'),
      tools: level('tool_calls'),
      costPerSuccess: props.adapter === 'mock' ? SIM : level('cost_per_success'),
    };
  });
});
</script>

<template>
  <table class="w-full text-sm" data-testid="summary-table">
    <thead>
      <tr class="border-b text-left text-slate-600">
        <th class="py-1 pr-3">Configuration</th>
        <th class="pr-3">Pass rate (95% t-interval over tasks)</th>
        <th class="pr-3">Cost / trial</th>
        <th class="pr-3">Cost / success (plain figure)</th>
        <th class="pr-3">Duration / trial</th>
        <th class="pr-3">Tool calls / trial</th>
        <th class="pr-3">Scored trials</th>
        <th>Excluded</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="r in rows" :key="r.c.configId" class="border-b">
        <td class="py-1 pr-3 font-medium">
          {{ r.c.name }}
          <span v-if="r.c.configId === baselineConfigId" class="ml-1 rounded bg-slate-200 px-1 text-xs font-normal">baseline</span>
        </td>
        <td class="pr-3">
          <span class="font-medium">{{ pct(r.c.estimate, 1) }}</span> <span class="text-slate-500">({{ r.interval }})</span>
        </td>
        <td class="pr-3">{{ r.cost }}</td>
        <td class="pr-3">{{ r.costPerSuccess }}</td>
        <td class="pr-3">{{ r.duration }}</td>
        <td class="pr-3">{{ r.tools }}</td>
        <td class="pr-3">{{ r.c.usedTrials }} over {{ r.c.tasks }} tasks</td>
        <td :class="r.c.excludedTrials ? 'text-red-700' : 'text-slate-500'">
          {{ r.c.excludedTrials }} ({{ r.c.infraErrors }} infra error{{ r.c.infraErrors === 1 ? '' : 's' }}, {{ pct(r.c.infraShare, 1) }} of
          finished)
        </td>
      </tr>
    </tbody>
  </table>
</template>
