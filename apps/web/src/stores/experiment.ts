import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { ComparisonResponse, ProgressSnapshot } from '@evals/shared';
import { api, ApiError, type ExperimentSummary } from '../api';

/** State of the experiment detail page: the experiment, its comparison, and live progress from the SSE stream. */
export const useExperimentStore = defineStore('experiment', () => {
  const experiment = ref<ExperimentSummary | null>(null);
  const comparison = ref<ComparisonResponse | null>(null);
  const category = ref<string>('');
  const error = ref<string | null>(null);
  const loading = ref(false);
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let currentId = '';

  const baselineName = computed(() => {
    const m = comparison.value?.metrics[0];
    return m?.configs.find((c) => c.configId === comparison.value?.baselineConfigId)?.name ?? 'baseline';
  });

  async function loadComparison(): Promise<void> {
    if (!currentId) return;
    try {
      comparison.value = await api.comparison(currentId, category.value ? { category: category.value } : {});
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  }

  /** The comparison costs a bootstrap per metric, so it is recomputed at most every few seconds while trials finish. */
  function scheduleComparison(): void {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void loadComparison();
    }, 3000);
  }

  async function open(id: string): Promise<void> {
    close();
    currentId = id;
    loading.value = true;
    error.value = null;
    category.value = '';
    try {
      experiment.value = await api.experiment(id);
      await loadComparison();
    } catch (e) {
      error.value = e instanceof ApiError || e instanceof Error ? e.message : String(e);
      loading.value = false;
      return;
    }
    loading.value = false;
    source = new EventSource('/api/experiments/' + id + '/stream');
    source.addEventListener('progress', (ev) => {
      const snap = JSON.parse((ev as MessageEvent<string>).data) as ProgressSnapshot;
      const finished =
        experiment.value &&
        snap.counts.scored + snap.counts.infra_error !== experiment.value.counts.scored + experiment.value.counts.infra_error;
      if (experiment.value) experiment.value = { ...experiment.value, status: snap.status, counts: snap.counts };
      if (finished || snap.status !== 'running') scheduleComparison();
    });
  }

  function close(): void {
    source?.close();
    source = null;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  async function setCategory(c: string): Promise<void> {
    category.value = c;
    await loadComparison();
  }

  async function refresh(): Promise<void> {
    if (!currentId) return;
    experiment.value = await api.experiment(currentId);
    await loadComparison();
  }

  return { experiment, comparison, category, error, loading, baselineName, open, close, setCategory, refresh };
});
