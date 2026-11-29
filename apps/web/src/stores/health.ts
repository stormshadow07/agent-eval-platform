import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { HealthResponse } from '@evals/shared';
import { api } from '../api';

export const useHealthStore = defineStore('health', () => {
  const health = ref<HealthResponse | null>(null);
  const error = ref<string | null>(null);

  async function refresh(): Promise<void> {
    try {
      health.value = await api.health();
      error.value = null;
    } catch (e) {
      health.value = null;
      error.value = e instanceof Error ? e.message : String(e);
    }
  }
  return { health, error, refresh };
});
