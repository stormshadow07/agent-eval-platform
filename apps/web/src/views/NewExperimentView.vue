<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api, type ConfigRow, type TaskSetRow } from '../api';
import { splitVersions } from '../format';
import { useHealthStore } from '../stores/health';

const router = useRouter();
const health = useHealthStore();

const taskSets = ref<TaskSetRow[]>([]);
const configs = ref<ConfigRow[]>([]);
const taskCount = ref<number | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);

const form = ref({
  name: '',
  taskSetId: '',
  baselineConfigId: '',
  configIds: [] as string[],
  repeats: 5,
  concurrency: 2,
  budgetUsd: 5,
  seed: 1,
  adapter: '' as '' | 'mock' | 'hermes',
});

onMounted(async () => {
  try {
    [taskSets.value, configs.value] = await Promise.all([api.taskSets(), api.configs()]);
    await health.refresh();
    form.value.adapter = health.health?.adapter ?? 'mock';
    const first = splitVersions(taskSets.value).current[0];
    if (first) form.value.taskSetId = first.id;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});
watch(
  () => form.value.taskSetId,
  async (id) => {
    taskCount.value = id ? (await api.taskSet(id)).tasks.length : null;
  },
);
const versions = computed(() => splitVersions(taskSets.value));
const trialCount = computed(() => (taskCount.value ?? 0) * (1 + form.value.configIds.length) * form.value.repeats);
const valid = computed(
  () => form.value.name.trim() && form.value.taskSetId && form.value.baselineConfigId && form.value.configIds.length > 0,
);
const others = computed(() => configs.value.filter((c) => c.id !== form.value.baselineConfigId));

async function create() {
  busy.value = true;
  error.value = null;
  try {
    const f = form.value;
    const e = await api.createExperiment({
      name: f.name.trim(),
      taskSetId: f.taskSetId,
      baselineConfigId: f.baselineConfigId,
      configIds: f.configIds.filter((id) => id !== f.baselineConfigId),
      repeats: f.repeats,
      concurrency: f.concurrency,
      budgetUsd: f.budgetUsd,
      seed: f.seed,
      adapter: f.adapter || undefined,
    });
    await router.push('/experiments/' + e.id); // the draft page shows the cost estimate and the Start button
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <h1 class="mb-5 text-3xl font-semibold">New experiment</h1>
  <form class="card max-w-2xl space-y-4" @submit.prevent="create">
    <label class="block text-sm font-medium"
      >Name
      <input
        v-model="form.name"
        required
        class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
        data-testid="exp-name"
      />
    </label>
    <label class="block text-sm font-medium"
      >Task set
      <select v-model="form.taskSetId" class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-normal">
        <option v-for="t in versions.current" :key="t.id" :value="t.id">{{ t.name }}</option>
        <optgroup v-if="versions.older.length" label="Older versions (kept for earlier experiments)">
          <option v-for="t in versions.older" :key="t.id" :value="t.id">{{ t.name }}, version {{ t.version.slice(0, 8) }}</option>
        </optgroup>
      </select>
    </label>
    <label class="block text-sm font-medium"
      >Baseline configuration
      <select
        v-model="form.baselineConfigId"
        class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-normal"
        data-testid="exp-baseline"
      >
        <option value="" disabled>Choose...</option>
        <option v-for="c in configs" :key="c.id" :value="c.id">{{ c.name }} - {{ c.model }}</option>
      </select>
    </label>
    <fieldset>
      <legend class="text-sm font-medium">Compare against (one or more)</legend>
      <label v-for="c in others" :key="c.id" class="mt-1 flex items-center gap-2 text-sm">
        <input v-model="form.configIds" type="checkbox" :value="c.id" /> {{ c.name }} - {{ c.model }}
        <span class="text-slate-500"
          >{{ c.skills.length ? 'skills: ' + c.skills.join(', ') : '' }} {{ c.memory.enabled ? 'memory on' : '' }}</span
        >
      </label>
      <p v-if="!others.length" class="text-sm text-slate-500">
        Pick a baseline first, or <RouterLink to="/library" class="link">create configurations</RouterLink>.
      </p>
    </fieldset>
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <label class="block text-sm font-medium"
        >Repeats
        <input
          v-model.number="form.repeats"
          type="number"
          min="1"
          max="50"
          class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
      /></label>
      <label class="block text-sm font-medium"
        >Concurrency
        <input
          v-model.number="form.concurrency"
          type="number"
          min="1"
          max="8"
          class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
      /></label>
      <label class="block text-sm font-medium"
        >Budget (USD)
        <input
          v-model.number="form.budgetUsd"
          type="number"
          min="0"
          step="0.5"
          class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
      /></label>
      <label class="block text-sm font-medium"
        >Seed
        <input v-model.number="form.seed" type="number" class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
      /></label>
    </div>
    <label class="block text-sm font-medium"
      >Agent adapter
      <select
        v-model="form.adapter"
        class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-normal"
        data-testid="exp-adapter"
      >
        <option value="mock">mock (simulated, free, no key needed)</option>
        <option value="hermes">hermes (real model calls, costs money)</option>
      </select>
    </label>
    <p v-if="form.adapter === 'mock'" class="rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
      Mock mode: the agent is simulated and no model is called.
    </p>
    <p class="text-sm text-slate-700" data-testid="trial-count">
      This creates <strong>{{ trialCount }}</strong> trials ({{ taskCount ?? '?' }} tasks x {{ 1 + form.configIds.length }} configurations x
      {{ form.repeats }} repeats). The cost estimate appears on the next page, before anything runs.
    </p>
    <p v-if="error" class="text-sm text-red-700">{{ error }}</p>
    <button type="submit" :disabled="!valid || busy" class="btn" data-testid="exp-create">Create draft</button>
  </form>
</template>
