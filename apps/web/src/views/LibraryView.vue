<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, type ConfigRow, type TaskRow, type TaskSetRow } from '../api';
import { splitVersions } from '../format';

const configs = ref<ConfigRow[]>([]);
const taskSets = ref<TaskSetRow[]>([]);
const showOlder = ref(false);
const versions = computed(() => splitVersions(taskSets.value));
const openSet = ref<(TaskSetRow & { tasks: TaskRow[] }) | null>(null);
const error = ref<string | null>(null);
const message = ref<string | null>(null);

const blank = () => ({
  name: '',
  label: '',
  model: 'claude-haiku-4-5',
  provider: 'anthropic',
  toolsets: 'terminal,file',
  skills: '',
  memoryEnabled: false,
  seedUserMd: '',
  seedMemoryMd: '',
  maxTurns: 20,
});
const form = ref(blank());
const split = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

async function load() {
  try {
    [configs.value, taskSets.value] = await Promise.all([api.configs(), api.taskSets()]);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);

async function createConfig() {
  error.value = null;
  message.value = null;
  const f = form.value;
  try {
    const row = await api.createConfig({
      name: f.name.trim(),
      label: f.label.trim(),
      model: f.model.trim(),
      provider: f.provider.trim(),
      toolsets: split(f.toolsets),
      skills: split(f.skills),
      memory: {
        enabled: f.memoryEnabled,
        ...(f.seedUserMd ? { seedUserMd: f.seedUserMd } : {}),
        ...(f.seedMemoryMd ? { seedMemoryMd: f.seedMemoryMd } : {}),
      },
      maxTurns: f.maxTurns,
    });
    message.value = 'Configuration "' + row.name + '" saved (configurations are immutable; identical behaviour returns the existing one).';
    form.value = blank();
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
async function sync() {
  const r = await api.syncTaskSets();
  message.value =
    'Synced ' +
    r.synced.map((s) => s.key + ' (' + s.status + ')').join(', ') +
    (r.errors.length ? '. Errors: ' + r.errors.map((e) => e.key + ': ' + e.message).join('; ') : '');
  await load();
}
async function view(id: string) {
  openSet.value = openSet.value?.id === id ? null : await api.taskSet(id);
}
const categories = (rows: TaskRow[]) => [...new Set(rows.map((r) => r.category))];
</script>

<template>
  <h1 class="mb-5 text-3xl font-semibold">Configurations and task sets</h1>
  <p v-if="error" class="mb-2 text-red-700">{{ error }}</p>
  <p v-if="message" class="mb-2 rounded border border-emerald-300 bg-emerald-50 p-2 text-sm">{{ message }}</p>

  <section class="mb-8">
    <h2 class="mb-2 text-lg font-semibold">Configurations</h2>
    <table class="w-full text-sm" data-testid="config-list">
      <thead>
        <tr class="border-b text-left text-slate-600">
          <th class="py-1 pr-3">Name</th>
          <th class="pr-3">Model</th>
          <th class="pr-3">Toolsets</th>
          <th class="pr-3">Skills</th>
          <th class="pr-3">Memory</th>
          <th>Max turns</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="c in configs" :key="c.id" class="border-b align-top">
          <td class="py-1 pr-3 font-medium">{{ c.name }}</td>
          <td class="pr-3">{{ c.provider }} / {{ c.model }}</td>
          <td class="pr-3">{{ c.toolsets.join(', ') }}</td>
          <td class="pr-3">{{ c.skills.join(', ') || 'none' }}</td>
          <td class="pr-3">
            <template v-if="c.memory.enabled"
              >on
              <details v-if="c.memory.seedUserMd || c.memory.seedMemoryMd" class="text-xs text-slate-600">
                <summary class="cursor-pointer">seeds</summary>
                <pre v-if="c.memory.seedUserMd" class="whitespace-pre-wrap">USER.md: {{ c.memory.seedUserMd }}</pre>
                <pre v-if="c.memory.seedMemoryMd" class="whitespace-pre-wrap">MEMORY.md: {{ c.memory.seedMemoryMd }}</pre>
              </details>
            </template>
            <template v-else>off</template>
          </td>
          <td>{{ c.maxTurns }}</td>
        </tr>
      </tbody>
    </table>

    <form class="card mt-4 max-w-2xl space-y-3" @submit.prevent="createConfig">
      <h3 class="font-semibold">New configuration</h3>
      <div class="grid grid-cols-2 gap-3">
        <label class="block text-sm font-medium"
          >Name
          <input
            v-model="form.name"
            required
            class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
            data-testid="cfg-name"
        /></label>
        <label class="block text-sm font-medium"
          >Model <input v-model="form.model" required class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
        /></label>
        <label class="block text-sm font-medium"
          >Provider <input v-model="form.provider" required class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
        /></label>
        <label class="block text-sm font-medium"
          >Max turns
          <input
            v-model.number="form.maxTurns"
            type="number"
            min="1"
            max="500"
            class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
        /></label>
        <label class="block text-sm font-medium"
          >Toolsets (comma separated, at least one)<input
            v-model="form.toolsets"
            required
            class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
        /></label>
        <label class="block text-sm font-medium"
          >Skill packs (comma separated; needs the "skills" toolset)<input
            v-model="form.skills"
            class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
        /></label>
      </div>
      <label class="flex items-center gap-2 text-sm font-medium"
        ><input v-model="form.memoryEnabled" type="checkbox" /> Memory enabled</label
      >
      <template v-if="form.memoryEnabled">
        <label class="block text-sm font-medium"
          >USER.md seed<textarea
            v-model="form.seedUserMd"
            rows="3"
            class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
          />
        </label>
        <label class="block text-sm font-medium"
          >MEMORY.md seed<textarea
            v-model="form.seedMemoryMd"
            rows="2"
            class="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-normal"
          />
        </label>
      </template>
      <button type="submit" class="btn" data-testid="cfg-save">Save configuration</button>
    </form>
  </section>

  <section>
    <div class="mb-2 flex items-center gap-3">
      <h2 class="text-lg font-semibold">Task sets</h2>
      <button class="rounded border px-2 py-0.5 text-sm" @click="sync">Re-read task-sets/ from disk</button>
    </div>
    <ul class="space-y-2" data-testid="taskset-list">
      <li v-for="t in [...versions.current, ...(showOlder ? versions.older : [])]" :key="t.id" class="card !p-4">
        <div class="flex flex-wrap items-center gap-3">
          <button class="link font-medium" @click="view(t.id)">{{ t.name }}</button>
          <span v-if="versions.current.includes(t)" class="chip border-emerald-200 bg-emerald-50 text-emerald-800">current</span>
          <span v-else class="chip border-slate-300 bg-slate-100 text-slate-600">older version, used by earlier experiments</span>
          <span class="text-xs text-slate-500">{{ t.key }} - version {{ t.version.slice(0, 12) }}</span>
        </div>
        <p class="text-sm text-slate-600">{{ t.description }}</p>
        <div v-if="openSet?.id === t.id" class="mt-2">
          <p class="mb-1 text-sm">{{ openSet.tasks.length }} tasks in {{ categories(openSet.tasks).length }} categories.</p>
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b text-left text-slate-600">
                <th class="py-1 pr-3">Task</th>
                <th class="pr-3">Category</th>
                <th class="pr-3">Steps</th>
                <th class="pr-3">Scorers</th>
                <th>Timeout / turns</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="k in openSet.tasks" :key="k.id" class="border-b align-top">
                <td class="py-1 pr-3">
                  <details>
                    <summary class="cursor-pointer">{{ k.key }}</summary>
                    <p v-for="(s, i) in k.steps" :key="i" class="whitespace-pre-wrap text-xs text-slate-600">
                      Step {{ i + 1 }}: {{ s.prompt }}
                    </p>
                  </details>
                </td>
                <td class="pr-3">{{ k.category }}</td>
                <td class="pr-3">{{ k.steps.length }}</td>
                <td class="pr-3">{{ k.scorers.map((s) => s.type).join(', ') }}</td>
                <td>{{ k.timeoutSec }} s / {{ k.maxTurns }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </li>
    </ul>
    <p v-if="versions.older.length" class="mt-3 text-sm text-slate-600">
      <button class="link" @click="showOlder = !showOlder">
        {{ showOlder ? 'Hide' : 'Show' }} {{ versions.older.length }} older version{{ versions.older.length === 1 ? '' : 's' }}
      </button>
      A task set gets a new version whenever its files change. Older versions are kept so that every earlier experiment stays tied to the
      exact tasks it ran.
    </p>
  </section>
</template>
