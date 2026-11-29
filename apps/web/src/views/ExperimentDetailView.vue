<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { api, ApiError, type ConfigRow, type Estimate } from '../api';
import CategoryTable from '../components/CategoryTable.vue';
import CountsBar from '../components/CountsBar.vue';
import ForestPlot from '../components/ForestPlot.vue';
import MockBadge from '../components/MockBadge.vue';
import SummaryTable from '../components/SummaryTable.vue';
import TaskGrid from '../components/TaskGrid.vue';
import VerdictBanner from '../components/VerdictBanner.vue';
import { usd, when } from '../format';
import { useExperimentStore } from '../stores/experiment';

const props = defineProps<{ id: string }>();
const store = useExperimentStore();
const estimate = ref<Estimate | null>(null);
const actionError = ref<string | null>(null);
const needsConfirm = ref(false);
const newBudget = ref<number | null>(null);

const exp = computed(() => store.experiment);
const cmp = computed(() => store.comparison);
const primary = computed(() => cmp.value?.metrics.find((m) => m.primary) ?? cmp.value?.metrics[0]);
/** Fully correct runs per configuration, summed over the tasks shown. */
const passes = computed(() => {
  const out: Record<string, number> = {};
  for (const t of cmp.value?.tasks ?? []) for (const [id, c] of Object.entries(t.configs)) out[id] = (out[id] ?? 0) + c.passes;
  return out;
});
const others = computed(() => primary.value?.comparisons ?? []);

/** Skill opening counts, only for configurations that had a skill pack available. */
const skills = ref<Record<string, { scored: number; opened: number }>>({});
/** Name and model of every configuration in this experiment, baseline first. */
const allConfigs = ref<ConfigRow[]>([]);
const setups = computed(() => {
  const e = exp.value;
  if (!e) return [];
  return [e.baselineConfigId, ...e.configIds]
    .map((id) => allConfigs.value.find((c) => c.id === id))
    .filter((c): c is ConfigRow => Boolean(c));
});
const models = computed(() => Object.fromEntries(allConfigs.value.map((c) => [c.id, c.model])));
async function loadSkills() {
  skills.value = await api.skillUsage(props.id).catch(() => ({}));
}
async function load() {
  await store.open(props.id);
  await loadSkills();
  allConfigs.value = await api.configs().catch(() => []);
  if (store.experiment?.status === 'draft') estimate.value = await api.estimate(props.id).catch(() => null);
}
onMounted(load);
watch(() => props.id, load);
onBeforeUnmount(() => store.close());

async function act(fn: () => Promise<unknown>) {
  actionError.value = null;
  try {
    await fn();
    needsConfirm.value = false;
    await store.refresh();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'BUDGET_EXCEEDS') {
      needsConfirm.value = true;
      actionError.value = e.message;
    } else actionError.value = e instanceof Error ? e.message : String(e);
  }
}
const start = (confirm: boolean) => act(() => api.start(props.id, confirm));
</script>

<template>
  <p v-if="store.error" class="text-red-700">{{ store.error }}</p>
  <p v-else-if="store.loading || !exp" class="text-slate-500">Loading...</p>
  <section v-else class="space-y-6">
    <header>
      <div class="flex flex-wrap items-center gap-3">
        <h1 class="text-2xl font-semibold leading-tight">{{ exp.name }}</h1>
        <MockBadge :adapter="exp.adapter" />
        <span class="chip border-slate-300 bg-white text-slate-700" data-testid="status">{{ exp.status }}</span>
      </div>
      <p v-if="exp.adapter === 'mock'" class="mt-2 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
        This experiment ran on the <strong>mock adapter</strong>: the agent is simulated and no model was called. The numbers show how the
        platform works, not how any real model behaves.
      </p>
      <p v-if="setups.length" class="mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="setups">
        <span class="text-slate-500">Setups compared:</span>
        <span v-for="(c, i) in setups" :key="c.id" class="chip border-slate-300 bg-white !font-medium text-slate-800">
          {{ c.name }}<span class="ml-1.5 font-normal text-indigo-700">{{ exp.adapter === 'mock' ? 'simulated, no model' : c.model }}</span
          ><span v-if="i === 0" class="ml-1.5 font-normal text-slate-400">baseline</span>
        </span>
      </p>
      <p class="num mt-2 text-sm text-slate-500">
        {{ exp.repeats }} repeats, concurrency {{ exp.concurrency }}, budget {{ usd(exp.budgetUsd, 2) }}, seed {{ exp.seed }} - created
        {{ when(exp.createdAt) }} <template v-if="exp.finishedAt"> - finished {{ when(exp.finishedAt) }}</template> -
        <a :href="'/api/experiments/' + exp.id + '/export'" class="link">export JSON</a>
      </p>
      <p v-if="exp.statusNote" class="mt-2 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">{{ exp.statusNote }}</p>
    </header>

    <div class="card">
      <CountsBar :counts="exp.counts" />
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button v-if="['running'].includes(exp.status)" class="btn-quiet" @click="act(() => api.cancel(id))">Cancel</button>
        <template
          v-if="['paused', 'cancelled', 'completed'].includes(exp.status) && (exp.status !== 'completed' || exp.counts.infra_error > 0)"
        >
          <label v-if="exp.status === 'paused'" class="text-sm"
            >New budget (USD)
            <input v-model.number="newBudget" type="number" min="0" step="0.5" class="ml-1 w-24 rounded border px-1 py-0.5" />
          </label>
          <button class="btn-quiet" @click="act(() => api.resume(id, newBudget ?? undefined))">
            {{ exp.status === 'completed' ? 'Re-queue infrastructure errors' : 'Resume' }}
          </button>
        </template>
      </div>
      <p v-if="actionError && !needsConfirm" class="mt-2 text-sm text-red-700">{{ actionError }}</p>
    </div>

    <section v-if="exp.status === 'draft'" class="card" data-testid="draft-panel">
      <h2 class="card-title">Ready to start</h2>
      <p class="text-sm">{{ exp.counts.total }} trials are queued. Budget cap: {{ usd(exp.budgetUsd, 2) }}.</p>
      <p v-if="exp.adapter === 'mock'" class="mt-1 text-sm">Cost: n/a (simulated). The mock adapter spends no money.</p>
      <template v-else-if="estimate">
        <p v-if="estimate.totalUsd" class="mt-1 text-sm">
          Estimated cost: <strong>{{ usd(estimate.totalUsd.expected, 2) }}</strong> (range {{ usd(estimate.totalUsd.low, 2) }} to
          {{ usd(estimate.totalUsd.high, 2) }}).
        </p>
        <p v-else class="mt-1 text-sm">Cost estimate: unknown (no price or history for this model).</p>
        <p class="text-xs text-slate-500">{{ estimate.note }}</p>
      </template>
      <p v-if="actionError" class="mt-2 rounded border border-red-300 bg-red-50 p-2 text-sm text-red-800">{{ actionError }}</p>
      <div class="mt-3 flex gap-2">
        <button v-if="!needsConfirm" class="btn" @click="start(false)">Start</button>
        <button v-else class="btn !bg-red-700" @click="start(true)">Start anyway (over budget)</button>
      </div>
    </section>

    <template v-if="cmp && exp.status !== 'draft'">
      <div class="flex flex-wrap items-center gap-3">
        <label class="text-sm font-medium" for="cat">Task category</label>
        <select
          id="cat"
          class="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
          :value="store.category"
          data-testid="category-select"
          @change="store.setCategory(($event.target as HTMLSelectElement).value)"
        >
          <option value="">All tasks</option>
          <option v-for="c in cmp.availableCategories" :key="c" :value="c">{{ c }}</option>
        </select>
        <span v-if="!cmp.complete" class="text-sm text-amber-800">Trials are still running: numbers describe the data so far.</span>
        <span v-if="store.category" class="text-sm text-slate-600"
          >Everything below is restricted to the "{{ store.category }}" tasks.</span
        >
      </div>

      <template v-for="row in others" :key="row.configId">
        <VerdictBanner
          :row="row"
          :baseline="primary?.configs.find((c) => c.configId === cmp!.baselineConfigId)"
          :other="primary?.configs.find((c) => c.configId === row.configId)"
          :passes="passes"
          :skills="skills"
          :models="exp.adapter === 'mock' ? {} : models"
        />
        <div class="card">
          <h2 class="card-title">{{ row.name }} against {{ store.baselineName }}: effect on every metric</h2>
          <ForestPlot :metrics="cmp.metrics" :config-id="row.configId" :adapter="exp.adapter" />
        </div>
      </template>

      <div class="card">
        <h2 class="card-title">Configurations</h2>
        <SummaryTable :metrics="cmp.metrics" :baseline-config-id="cmp.baselineConfigId" :adapter="exp.adapter" />
        <p class="mt-2 text-xs text-slate-500">
          Cost is computed from tokens and a local price table, not from invoices. Excluded = trials left out of the analysis
          (infrastructure errors, cancelled, unfinished).
        </p>
      </div>

      <div v-if="cmp.categories.length" class="card">
        <h2 class="card-title">Pass rate by task category</h2>
        <CategoryTable
          :categories="cmp.categories"
          :baseline-config-id="cmp.baselineConfigId"
          :selected="store.category"
          @select="store.setCategory"
        />
      </div>

      <div v-if="primary" class="card">
        <h2 class="card-title">Tasks by configuration</h2>
        <TaskGrid
          :adapter="exp.adapter"
          :experiment-id="exp.id"
          :tasks="cmp.tasks"
          :configs="primary.configs"
          :baseline-config-id="cmp.baselineConfigId"
        />
      </div>
    </template>
    <p class="text-sm"><RouterLink to="/" class="link">&larr; Back to experiments</RouterLink></p>
  </section>
</template>
