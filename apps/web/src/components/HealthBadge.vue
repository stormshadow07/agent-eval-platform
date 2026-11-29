<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useHealthStore } from '../stores/health';

const store = useHealthStore();
onMounted(() => void store.refresh());

const hermes = computed(() => {
  const h = store.health?.hermes;
  return h?.available ? (h.version ?? 'available') : `not available${h?.error ? ` (${h.error})` : ''}`;
});
</script>

<template>
  <div class="text-xs text-slate-300" data-testid="health">
    <p v-if="store.error" class="text-red-300">API unreachable: {{ store.error }}</p>
    <p v-else-if="!store.health">Checking API...</p>
    <p v-else class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span class="flex items-center gap-1.5 font-medium text-emerald-300">
        <span class="h-2 w-2 rounded-full bg-emerald-400" />API {{ store.health.status }} · database {{ store.health.database }}
      </span>
      <span>Hermes: {{ hermes }}</span>
      <span>Model API key: {{ store.health.providerKeySet ? 'set' : 'not set' }}</span>
      <span title="Each experiment shows its own adapter; this is only the default offered for new ones."
        >Default adapter for new experiments: <span class="font-medium text-white">{{ store.health.adapter }}</span></span
      >
    </p>
  </div>
</template>
