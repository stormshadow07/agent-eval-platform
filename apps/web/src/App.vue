<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router';
import HealthBadge from './components/HealthBadge.vue';
</script>

<template>
  <header class="bg-slate-900 text-white">
    <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-2 px-4 py-3">
      <nav class="flex items-center gap-7">
        <RouterLink to="/" class="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
          <svg viewBox="0 0 32 32" class="h-7 w-7" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#4f46e5" />
            <path d="M8 21l5-6 4 3 7-9" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          Agent Evals
        </RouterLink>
        <RouterLink to="/" class="text-sm text-slate-300 hover:text-white" exact-active-class="!text-white font-medium"
          >Experiments</RouterLink
        >
        <RouterLink to="/library" class="text-sm text-slate-300 hover:text-white" active-class="!text-white font-medium"
          >Configurations and task sets</RouterLink
        >
      </nav>
      <HealthBadge />
    </div>
  </header>
  <main class="mx-auto max-w-6xl px-4 py-8">
    <RouterView />
  </main>
</template>
