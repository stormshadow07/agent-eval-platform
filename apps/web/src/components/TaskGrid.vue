<script setup lang="ts">
import { ref } from 'vue';
import { RouterLink } from 'vue-router';
import type { ComparisonConfigSummary, TaskTableRow } from '@evals/shared';
import { api, type TrialRow } from '../api';
import { usd } from '../format';

/**
 * Task x configuration grid. Each cell is passes over scored repeats, shaded by the pass fraction. Marks: "flaky"
 * (fraction strictly between 0 and 1) and, for non-baseline configurations, improved / regressed against the baseline.
 * Click a cell to list its trials, one more click opens the run.
 */
const props = defineProps<{
  experimentId: string;
  tasks: TaskTableRow[];
  configs: ComparisonConfigSummary[];
  baselineConfigId: string;
  adapter: string;
}>();

const open = ref<{ taskId: string; configId: string } | null>(null);
const trials = ref<TrialRow[]>([]);
const loading = ref(false);

async function toggle(taskId: string, configId: string) {
  if (open.value?.taskId === taskId && open.value.configId === configId) {
    open.value = null;
    return;
  }
  open.value = { taskId, configId };
  loading.value = true;
  try {
    trials.value = await api.trials(props.experimentId, { taskId, configId });
  } finally {
    loading.value = false;
  }
}

/** One pip per scored repeat: passes first (filled), then failures (hollow). */
const pips = (t: TaskTableRow, id: string) => {
  const c = t.configs[id];
  if (!c || c.scored === 0) return [];
  return Array.from({ length: c.scored }, (_, i) => i < c.passes);
};
const onlyDiffering = ref(false);
const differs = (t: TaskTableRow) => Object.values(t.versusBaseline).some((v) => v.status === 'improved' || v.status === 'regressed');
const shown = (rows: TaskTableRow[]) => (onlyDiffering.value ? rows.filter(differs) : rows);
const cell = (t: TaskTableRow, id: string) => t.configs[id];
const label = (t: TaskTableRow, id: string) => {
  const c = cell(t, id);
  return !c || c.scored === 0 ? '-' : c.passes + '/' + c.scored;
};
const statusClass = (r: TrialRow) =>
  r.status === 'infra_error' ? 'text-red-700' : r.passed ? 'text-emerald-700' : r.status === 'scored' ? 'text-rose-700' : 'text-slate-500';
const groups = (rows: TaskTableRow[]) => [...new Set(rows.map((r) => r.category))];
</script>

<template>
  <div class="mb-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
    <p class="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-full bg-emerald-500" /> repeat passed</span>
      <span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-full border-2 border-rose-400" /> repeat failed</span>
      <span class="flex items-center gap-1.5"><span class="font-semibold text-emerald-700">&#9650;</span> better than the baseline</span>
      <span class="flex items-center gap-1.5"><span class="font-semibold text-rose-700">&#9660;</span> worse than the baseline</span>
      <span>Click a cell to open its runs.</span>
    </p>
    <label class="flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
      <input v-model="onlyDiffering" type="checkbox" class="rounded" /> Only tasks that differ
    </label>
  </div>
  <table class="w-full text-sm" data-testid="task-grid">
    <thead>
      <tr class="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
        <th class="py-2 pr-3 font-semibold">Task</th>
        <th v-for="c in configs" :key="c.configId" class="pr-3 font-semibold">
          {{ c.name }}<span v-if="c.configId === baselineConfigId" class="ml-1 font-normal normal-case text-slate-400">(baseline)</span>
        </th>
      </tr>
    </thead>
    <tbody>
      <template v-for="cat in groups(shown(tasks))" :key="cat">
        <tr>
          <td :colspan="configs.length + 1" class="pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-indigo-700">
            {{ cat }}
          </td>
        </tr>
        <template v-for="t in shown(tasks).filter((x) => x.category === cat)" :key="t.taskId">
          <tr class="border-b border-slate-100" :class="differs(t) ? '' : 'text-slate-500'">
            <td class="py-1.5 pr-3" :class="differs(t) ? 'font-medium text-slate-900' : ''">{{ t.key }}</td>
            <td v-for="c in configs" :key="c.configId" class="py-0.5 pr-3">
              <button
                class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-indigo-50"
                :class="open?.taskId === t.taskId && open.configId === c.configId ? 'bg-indigo-50 ring-1 ring-indigo-300' : ''"
                :aria-label="t.key + ' under ' + c.name + ': ' + label(t, c.configId) + ' passed. Show trials.'"
                @click="toggle(t.taskId, c.configId)"
              >
                <span class="flex gap-1" aria-hidden="true">
                  <span
                    v-for="(ok, i) in pips(t, c.configId)"
                    :key="i"
                    class="h-2.5 w-2.5 rounded-full"
                    :class="ok ? 'bg-emerald-500' : 'border-2 border-rose-400'"
                  />
                </span>
                <span class="num w-8 font-medium text-slate-800">{{ label(t, c.configId) }}</span>
                <span
                  v-if="c.configId !== baselineConfigId && t.versusBaseline[c.configId]?.status === 'improved'"
                  class="text-xs font-semibold text-emerald-700"
                  title="Higher pass fraction than the baseline (a hint, not a test of this task)"
                  >&#9650; improved</span
                >
                <span
                  v-if="c.configId !== baselineConfigId && t.versusBaseline[c.configId]?.status === 'regressed'"
                  class="text-xs font-semibold text-rose-700"
                  title="Lower pass fraction than the baseline (a hint, not a test of this task)"
                  >&#9660; regressed</span
                >
                <span
                  v-if="cell(t, c.configId)?.flaky"
                  class="chip border-amber-200 bg-amber-50 !px-1.5 !py-0 !font-medium text-amber-800"
                  title="Passed some repeats and failed others"
                  >flaky</span
                >
                <span v-if="cell(t, c.configId)?.infraErrors" class="text-xs text-red-700"
                  >{{ cell(t, c.configId)?.infraErrors }} infra</span
                >
              </button>
            </td>
          </tr>
          <tr v-if="open?.taskId === t.taskId">
            <td :colspan="configs.length + 1" class="rounded-lg bg-indigo-50/60 px-4 py-3">
              <p v-if="loading" class="text-slate-500">Loading trials...</p>
              <ul v-else class="space-y-1">
                <li v-for="r in trials" :key="r.id" class="flex flex-wrap items-baseline gap-x-2">
                  <RouterLink :to="'/trials/' + r.id" class="link font-medium">repeat {{ r.repeatIndex + 1 }}</RouterLink>
                  <span :class="statusClass(r)" class="font-medium">{{
                    r.status === 'scored' ? (r.passed ? 'passed' : 'failed') : r.status
                  }}</span>
                  <span v-if="r.errorKind" class="text-slate-600">({{ r.errorKind }})</span>
                  <span class="num text-slate-500"
                    >{{ adapter === 'mock' ? 'cost n/a (simulated)' : usd(r.costUsd) }}, {{ r.toolCallCount ?? 0 }} tool calls</span
                  >
                  <code v-if="r.finalText" class="truncate rounded bg-white px-1.5 py-0.5 text-xs text-slate-700">{{
                    r.finalText.slice(0, 90)
                  }}</code>
                </li>
              </ul>
            </td>
          </tr>
        </template>
      </template>
    </tbody>
  </table>
</template>
