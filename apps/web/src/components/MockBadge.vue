<script setup lang="ts">
import type { AdapterName } from '@evals/shared';

defineProps<{ adapter: AdapterName; long?: boolean }>();
</script>

<template>
  <span
    v-if="adapter === 'mock'"
    class="chip border-amber-300 bg-amber-100 text-amber-900"
    data-testid="mock-badge"
    title="The agent is simulated. No model was called and these results say nothing about any real model."
  >
    MOCK{{ long ? ': simulated agent, no model was called' : '' }}
  </span>
  <span v-else class="chip border-indigo-200 bg-indigo-50 text-indigo-800">Hermes (real runs)</span>
</template>
