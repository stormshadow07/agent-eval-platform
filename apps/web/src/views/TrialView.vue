<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api, type TrialDetail, type TrialRow } from '../api';
import TrialPanel from '../components/TrialPanel.vue';

const props = defineProps<{ id: string }>();
const route = useRoute();
const router = useRouter();

const detail = ref<TrialDetail | null>(null);
const other = ref<TrialDetail | null>(null);
const siblings = ref<TrialRow[]>([]);
const error = ref<string | null>(null);

/** The same task and repeat under the other configurations of this experiment. */
const candidates = computed(() => siblings.value.filter((s) => s.id !== props.id && s.repeatIndex === detail.value?.trial.repeatIndex));

async function load() {
  error.value = null;
  other.value = null;
  try {
    detail.value = await api.trial(props.id);
    siblings.value = await api.trials(detail.value.trial.experimentId, { taskId: detail.value.trial.taskId });
    const cmpId = route.query.compare;
    if (typeof cmpId === 'string') other.value = await api.trial(cmpId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);
watch(() => [props.id, route.query.compare], load);

async function pick(ev: Event) {
  const v = (ev.target as HTMLSelectElement).value;
  await router.replace({ query: v ? { compare: v } : {} });
}
</script>

<template>
  <p v-if="error" class="text-red-700">{{ error }}</p>
  <p v-else-if="!detail" class="text-slate-500">Loading...</p>
  <section v-else class="space-y-4">
    <p class="text-sm">
      <RouterLink :to="'/experiments/' + detail.trial.experimentId" class="link">&larr; Back to the experiment</RouterLink>
    </p>
    <div class="flex flex-wrap items-center gap-3">
      <h1 class="text-2xl font-semibold">Run: {{ detail.task?.key }}</h1>
      <label class="text-sm" for="compare">Compare with</label>
      <select
        id="compare"
        :key="candidates.length + '-' + String(route.query.compare ?? '')"
        class="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm"
        data-testid="compare-select"
        @change="pick"
      >
        <option value="">(none)</option>
        <option v-for="c in candidates" :key="c.id" :value="c.id" :selected="c.id === route.query.compare">
          {{ c.configSnapshot.name }} - repeat {{ c.repeatIndex + 1 }} -
          {{ c.status === 'scored' ? (c.passed ? 'passed' : 'failed') : c.status }}
        </option>
      </select>
      <span v-if="!candidates.length" class="text-sm text-slate-500">No other configuration ran this task and repeat.</span>
    </div>
    <details v-if="detail.task" class="card !py-3 text-sm">
      <summary class="cursor-pointer font-medium">
        Task: {{ detail.task.category }}, {{ detail.task.steps.length }} step(s), timeout {{ detail.task.timeoutSec }} s, max turns
        {{ detail.task.maxTurns }}
      </summary>
      <p v-for="(s, i) in detail.task.steps" :key="i" class="mt-1 whitespace-pre-wrap">Step {{ i + 1 }}: {{ s.prompt }}</p>
    </details>
    <div :class="other ? 'grid gap-4 lg:grid-cols-2' : ''">
      <div>
        <h2 v-if="other" class="mb-2 text-lg font-semibold">{{ detail.trial.configSnapshot.name }}</h2>
        <TrialPanel :detail="detail" />
      </div>
      <div v-if="other">
        <h2 class="mb-2 text-lg font-semibold">{{ other.trial.configSnapshot.name }}</h2>
        <TrialPanel :detail="other" />
      </div>
    </div>
  </section>
</template>
