<script setup lang="ts">
import type { ComparisonResponse } from '@evals/shared';
import { fmtMetric, fmtP, pct } from '../format';

/**
 * Pass rate per task category. Exploratory: no verdicts. With fewer than 8 paired tasks (the minimum for any interval or
 * p-value in this app) only the two pass rates and the effect are shown; a zero-width interval is shown as "no variation".
 */
defineProps<{ categories: ComparisonResponse['categories']; baselineConfigId: string; selected: string }>();
defineEmits<{ select: [category: string] }>();
const MIN = 8;
</script>

<template>
  <table class="w-full text-sm" data-testid="category-table">
    <thead>
      <tr class="border-b text-left text-slate-600">
        <th class="py-1 pr-3">Category</th>
        <th class="pr-3">Tasks</th>
        <th class="pr-3">Baseline</th>
        <template v-for="c in categories[0]?.metric.configs.filter((x) => x.configId !== baselineConfigId) ?? []" :key="c.configId">
          <th class="pr-3">{{ c.name }}</th>
          <th class="pr-3">Effect</th>
          <th class="pr-3">95% interval and p</th>
          <th>Status</th>
        </template>
      </tr>
    </thead>
    <tbody>
      <tr v-for="cat in categories" :key="cat.category" class="border-b" :class="selected === cat.category ? 'bg-sky-50' : ''">
        <td class="py-1 pr-3">
          <button class="link font-medium" :title="'Filter the whole page to ' + cat.category" @click="$emit('select', cat.category)">
            {{ cat.category }}
          </button>
        </td>
        <td class="pr-3">{{ cat.tasks }}</td>
        <td class="pr-3">{{ pct(cat.metric.configs.find((c) => c.configId === baselineConfigId)?.estimate, 0) }}</td>
        <template v-for="cmp in cat.metric.comparisons" :key="cmp.configId">
          <td class="pr-3">{{ pct(cat.metric.configs.find((c) => c.configId === cmp.configId)?.estimate, 0) }}</td>
          <td class="pr-3">{{ fmtMetric('fraction', cmp.effect, true) }}</td>
          <td class="pr-3 text-slate-600">
            <template v-if="cmp.pairedTasks < MIN">not shown: fewer than {{ MIN }} tasks</template>
            <template v-else-if="cmp.noVariation">no variation between tasks</template>
            <template v-else>
              {{ fmtMetric('fraction', cmp.lo, true) }} to {{ fmtMetric('fraction', cmp.hi, true) }}, p = {{ fmtP(cmp.pValue) }}
            </template>
          </td>
          <td>
            <span class="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">exploratory</span>
          </td>
        </template>
      </tr>
    </tbody>
  </table>
  <p class="mt-1 text-xs text-slate-500">
    Per-category results are exploratory: they never carry a verdict. Categories with fewer than {{ MIN }} tasks show the pass rates and the
    effect only. Click a category to filter the page.
  </p>
</template>
