<script setup lang="ts">
import { computed } from 'vue';
import type { MetricResult } from '@evals/shared';
import { fmtMetric } from '../format';

/**
 * Hand-drawn SVG forest plot of the paired effect (other minus baseline), one row per metric: a dot for the effect, a bar
 * for the 95% interval, a vertical line at zero. Every row has its own scale because the metrics have different units.
 */
const props = defineProps<{ metrics: MetricResult[]; configId: string; adapter: string }>();

const W = 320;
const PAD = 14;
const ROW = 34;

interface Row {
  key: string;
  label: string;
  y: number;
  x0: number;
  xe: number | null;
  xlo: number | null;
  xhi: number | null;
  color: string;
  text: string;
  note: string;
}

const rows = computed<Row[]>(() => {
  const out: Row[] = [];
  props.metrics.forEach((m, i) => {
    if (m.plainFigureOnly) return; // a plain figure per configuration, no effect to plot
    if (props.adapter === 'mock' && m.key === 'cost_usd') return; // simulated tokens: no cost figures for mock experiments
    const c = m.comparisons.find((x) => x.configId === props.configId);
    if (!c) return;
    const values = [0, c.effect ?? 0, c.lo ?? 0, c.hi ?? 0];
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (max - min < 1e-12) {
      min -= 1;
      max += 1;
    }
    const pad = (max - min) * 0.12;
    min -= pad;
    max += pad;
    const x = (v: number) => PAD + ((v - min) / (max - min)) * (W - 2 * PAD);
    const color = c.verdict === null ? '#64748b' : c.verdict === 'better' ? '#047857' : c.verdict === 'worse' ? '#b91c1c' : '#475569';
    out.push({
      key: m.key,
      label: m.label + (m.exploratory ? ' (exploratory)' : ' (primary)'),
      y: i * ROW + ROW / 2,
      x0: x(0),
      xe: c.effect === null ? null : x(c.effect),
      xlo: c.lo === null ? null : x(c.lo),
      xhi: c.hi === null ? null : x(c.hi),
      color,
      text: c.effect === null ? 'n/a' : fmtMetric(m.unit, c.effect, true),
      note:
        c.lo === null || c.hi === null
          ? 'no interval (' + (c.pairedTasks < 8 ? 'fewer than 8 tasks' : 'n/a') + ')'
          : c.noVariation
            ? 'no variation between tasks'
            : fmtMetric(m.unit, c.lo, true) + ' to ' + fmtMetric(m.unit, c.hi, true),
    });
  });
  return out;
});
</script>

<template>
  <figure data-testid="forest-plot">
    <table class="w-full text-sm">
      <tbody>
        <tr v-for="r in rows" :key="r.key" class="border-t">
          <td class="w-56 py-0 pr-2 align-middle">{{ r.label }}</td>
          <td class="py-0 align-middle">
            <svg
              :viewBox="'0 0 ' + W + ' ' + ROW"
              :width="W"
              :height="ROW"
              role="img"
              :aria-label="r.label + ': ' + r.text + ', 95% interval ' + r.note"
            >
              <line :x1="r.x0" :x2="r.x0" y1="2" :y2="ROW - 2" stroke="#64748b" stroke-dasharray="3 3" />
              <line
                v-if="r.xlo !== null && r.xhi !== null"
                :x1="r.xlo"
                :x2="r.xhi"
                :y1="ROW / 2"
                :y2="ROW / 2"
                :stroke="r.color"
                stroke-width="3"
              />
              <line v-if="r.xlo !== null" :x1="r.xlo" :x2="r.xlo" :y1="ROW / 2 - 5" :y2="ROW / 2 + 5" :stroke="r.color" stroke-width="2" />
              <line v-if="r.xhi !== null" :x1="r.xhi" :x2="r.xhi" :y1="ROW / 2 - 5" :y2="ROW / 2 + 5" :stroke="r.color" stroke-width="2" />
              <circle v-if="r.xe !== null" :cx="r.xe" :cy="ROW / 2" r="5" :fill="r.color" />
            </svg>
          </td>
          <td class="py-0 pl-2 align-middle text-xs text-slate-700">
            <span class="font-medium">{{ r.text }}</span><br />{{ r.note }}
          </td>
        </tr>
      </tbody>
    </table>
    <figcaption class="mt-1 text-xs text-slate-500">
      Dot: effect (other minus baseline). Bar: 95% interval. Dashed line: zero. Each row has its own scale; the interval is a paired
      t-interval. Only the primary row carries a verdict; rows marked exploratory show effect and interval only. For cost, duration, tokens
      and tool calls lower is better.
    </figcaption>
  </figure>
</template>
