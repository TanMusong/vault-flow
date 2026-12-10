<template>
  <div class="card">
    <div class="task-list">
      <div v-if="tasksLoading" class="empty-state" v-t="'empty.loading'"></div>
      <div v-else-if="tasks.length === 0" class="empty-state" v-t="'empty.no_tasks'"></div>
      <TaskRow v-for="task in tasks" :key="task.id" :task="task" :site-name="getSiteName(task.site)" @open="router.push('/detail/' + task.id)" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { getLocale } from '../locales/index';
import TaskRow from '../components/TaskRow.vue';
import { useEventStream } from '../composables/useEventStream';
import { applyApiProgress, applyProgressEvent } from '../composables/taskDisplay';

const router = useRouter();
const tasks = ref<any[]>([]);
const tasksLoading = ref(true);
const siteNames = ref<Record<string, string | Record<string, string>>>({});

function getSiteName(site: string): string {
  const name = siteNames.value[site];
  if (!name) return site;
  if (typeof name === 'string') return name;
  const locale = getLocale();
  if (name[locale]) return name[locale];
  if (name['en-US']) return name['en-US'];
  return Object.values(name)[0] || site;
}

async function refresh() {
  try {
    const [tasksRes, providersRes] = await Promise.all([
      fetch('/api/tasks'),
      fetch('/api/providers'),
    ]);
    tasks.value = await tasksRes.json();
    // Run progress is server-authoritative — restores the bar after a page
    // refresh instead of waiting for the next SSE progress event.
    applyApiProgress(tasks.value);
    const providers = await providersRes.json();
    const map: Record<string, string | Record<string, string>> = {};
    for (const p of providers) { map[p.id] = p.site; }
    siteNames.value = map;
  } catch (e) {}
  tasksLoading.value = false;
}

useEventStream({
  'task:started': () => { refresh(); },
  'task:completed': () => { refresh(); },
  'task:failed': () => { refresh(); },
  'task:paused': () => { refresh(); },
  'scheduler:updated': () => { refresh(); },
  'task:progress': (data) => {
    applyProgressEvent(tasks.value, data);
    tasks.value = [...tasks.value];
  },
});

onMounted(() => {
  refresh();
});
</script>
