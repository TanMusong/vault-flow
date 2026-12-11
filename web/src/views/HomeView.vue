<template>
  <div class="home-view">
    <div class="stat-cards">
      <div class="stat-card">
        <div class="stat-card-info">
          <div class="stat-card-title" v-t="'stat.tasks'"></div>
          <div class="stat-card-value">{{ statsLoading ? '--' : stats.enabled + ' / ' + stats.total }}</div>
        </div>
        <div class="stat-card-icon gray"><i class="fa-solid fa-layer-group"></i></div>
      </div>
      <div class="stat-card">
        <div class="stat-card-info">
          <div class="stat-card-title" v-t="'stat.running'"></div>
          <div class="stat-card-value">{{ statsLoading ? '--' : stats.running }}</div>
        </div>
        <div class="stat-card-icon blue"><i class="fa-solid fa-bolt"></i></div>
      </div>
      <div class="stat-card">
        <div class="stat-card-info">
          <div class="stat-card-title" v-t="'stat.completed'"></div>
          <div class="stat-card-value">{{ statsLoading ? '--' : stats.completed }}</div>
        </div>
        <div class="stat-card-icon green"><i class="fa-solid fa-check"></i></div>
      </div>
      <div class="stat-card">
        <div class="stat-card-info">
          <div class="stat-card-title" v-t="'stat.total_downloaded'"></div>
          <div class="stat-card-value">{{ statsLoading ? '--' : stats.totalSize }}</div>
        </div>
        <div class="stat-card-icon purple"><i class="fa-solid fa-hard-drive"></i></div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title" v-t="'nav.active_tasks'"></h2>
        <router-link to="/tasks" class="card-link" v-t="'nav.view_all'"></router-link>
      </div>
      <div class="task-list">
        <div v-if="tasksLoading" class="empty-state" v-t="'empty.loading'"></div>
        <div v-else-if="tasks.length === 0" class="empty-state" v-t="'empty.no_tasks'"></div>
        <TaskRow v-for="task in tasks" :key="task.id" :task="task" :site-name="getSiteName(task.site)" @open="router.push('/detail/' + task.id)" />
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title" v-t="'nav.recent_downloads'"></h2>
      </div>
      <div class="task-list">
        <div v-if="downloadsLoading" class="empty-state" v-t="'empty.loading'"></div>
        <div v-else-if="downloads.length === 0" class="empty-state" v-t="'empty.no_downloads'"></div>
        <div v-for="d in downloads" :key="d.id" class="download-row" @click="selectedDownload = d">
          <div class="dl-icon" :style="{ background: 'rgba(149,152,158,0.1)' }">
            <i :class="downloadIcon(d)"></i>
          </div>
          <div class="dl-info">
            <MarqueeLine class="dl-name" :text="d.author || d.taskName" :speed="32" />
            <MarqueeLine class="dl-meta" :text="d.desc || 'No description'" :speed="32" />
          </div>
          <div class="dl-status">
            <div class="dl-status-top"><span class="dl-resource">{{ resourceText(d) }}</span> <div :class="d.state === 1 ? 'dl-success' : 'dl-fail'">{{ d.state === 1 ? t('status.completed') : t('status.failed') }}</div></div>
            <div class="dl-time">{{ isNarrow ? formatTimeShort(d.created_at) : formatTime(d.created_at) }}</div>
          </div>
        </div>
      </div>
    </div>

    <!-- Download Detail Overlay -->
    <DownloadDetailOverlay :download="selectedDownload" @close="selectedDownload = null" />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { t, getLocale } from '../locales/index';
import MarqueeLine from '../components/MarqueeLine.vue';
import TaskRow from '../components/TaskRow.vue';
import DownloadDetailOverlay from '../components/DownloadDetailOverlay.vue';
import { useEventStream } from '../composables/useEventStream';
import { applyApiProgress, applyProgressEvent } from '../composables/taskDisplay';

const router = useRouter();

interface Stat { total: number; enabled: number; running: number; completed: number; totalSize: string }
interface Task { id: string; name: string; site: string; paused: boolean; next_run: string; last_state: number; run_state: number; interval: number; downloadCount: number; _progress?: string; _nextRun?: number; progress?: { processed: number; total: number } | null }
interface Download { id: string; taskId: string; taskName: string; taskSite: string; author: string; desc: string; state: number; files: { type: string; fileSize: number }[]; created_at: string }

const statsLoading = ref(true);
const tasksLoading = ref(true);
const downloadsLoading = ref(true);
const stats = ref<Stat>({ total: 0, enabled: 0, running: 0, completed: 0, totalSize: '0 B' });
const tasks = ref<Task[]>([]);
const downloads = ref<Download[]>([]);
const selectedDownload = ref<any>(null);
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
function formatTime(timeStr: string) {
  if (!timeStr) return '';
  return new Date(timeStr.includes('T') ? timeStr : timeStr.replace(' ', 'T') + 'Z').toLocaleString();
}

/** Compact timestamp for narrow rows, where the full locale string would crowd
 *  the resource count off the line. */
function formatTimeShort(timeStr: string) {
  if (!timeStr) return '';
  const d = new Date(timeStr.includes('T') ? timeStr : timeStr.replace(' ', 'T') + 'Z');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function downloadIcon(d: Download) {
  if (!d.files || d.files.length === 0) return 'fa-solid fa-file';
  const hasVideo = d.files.some(f => f.type === 'video');
  const hasImage = d.files.some(f => f.type === 'image');
  if (hasVideo && hasImage) return 'fa-solid fa-layer-group';
  if (hasVideo) return 'fa-solid fa-video';
  return 'fa-solid fa-image';
}

function resourceText(d: Download) {
  if (!d.files) return '-';
  let photos = 0, videos = 0;
  d.files.forEach(f => { if (f.type === 'image') photos++; else if (f.type === 'video') videos++; });
  const parts: string[] = [];
  if (photos > 0) parts.push(photos + ' ' + t(photos === 1 ? 'count.photo' : 'count.photos'));
  if (videos > 0) parts.push(videos + ' ' + t(videos === 1 ? 'count.video' : 'count.videos'));
  return parts.join(' · ') || '-';
}

// Drives the narrow-screen download row layout and its compact timestamp.
const narrowQuery = window.matchMedia('(max-width: 768px)');
const isNarrow = ref(narrowQuery.matches);
const onNarrowChange = (e: MediaQueryListEvent) => { isNarrow.value = e.matches; };

async function refresh() {
  try {
    const [statsRes, tasksRes, dlRes, providersRes] = await Promise.all([
      fetch('/api/stats'),
      fetch('/api/tasks?active=1&limit=4'),
      fetch('/api/downloads?limit=8'),
      fetch('/api/providers'),
    ]);
    stats.value = await statsRes.json();
    tasks.value = await tasksRes.json();
    // Run progress is server-authoritative — restores the bar after a page
    // refresh instead of waiting for the next SSE progress event.
    applyApiProgress(tasks.value);
    downloads.value = (await dlRes.json()).items;
    const providers = await providersRes.json();
    const map: Record<string, string | Record<string, string>> = {};
    for (const p of providers) { map[p.id] = p.site; }
    siteNames.value = map;
  } catch (e) {}
  statsLoading.value = false;
  tasksLoading.value = false;
  downloadsLoading.value = false;
}

useEventStream({
  'task:started': () => { refresh(); },
  'task:completed': () => { refresh(); },
  'task:failed': () => { refresh(); },
  'task:paused': () => { refresh(); },
  'scheduler:updated': () => { refresh(); },
  'task:progress': (data) => {
    applyProgressEvent(tasks.value, data);
    // Trigger reactivity
    tasks.value = [...tasks.value];
  },
});

onMounted(() => {
  refresh();
  narrowQuery.addEventListener('change', onNarrowChange);
});
onUnmounted(() => {
  narrowQuery.removeEventListener('change', onNarrowChange);
});
</script>

<style>
.stat-cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 20px; }
@media (max-width: 900px) { .stat-cards { grid-template-columns: repeat(2, 1fr); } }
@media (max-width: 480px) { .stat-cards { grid-template-columns: 1fr; } }
@media (max-width: 768px) { .stat-card-value { font-size: 20px; } }
.stat-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; padding: 20px; display: flex; justify-content: space-between; align-items: center; min-height: 100px; }
.stat-card-info { display: flex; flex-direction: column; gap: 4px; }
.stat-card-title { font-size: 12px; color: #95989e; font-weight: 500; }
.stat-card-value { font-size: 28px; font-weight: 700; color: #fff; }
.stat-card-icon { width: 48px; height: 48px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 20px; }
.stat-card-icon.gray { background: rgba(149,152,158,0.15); color: #95989e; }
.stat-card-icon.blue { background: rgba(15,47,116,0.3); color: #4d8bff; }
.stat-card-icon.green { background: rgba(76,175,80,0.15); color: #4caf50; }
.stat-card-icon.purple { background: rgba(156,39,176,0.15); color: #ce93d8; }

.download-row { display: flex; align-items: center; gap: 16px; padding: 12px 16px; border-bottom: 1px solid #1e2226; border-radius: 8px; cursor: pointer; transition: background 0.15s; }
.download-row:hover { background: rgba(149,152,158,0.06); }
.download-row:last-child { border-bottom: none; }
.dl-icon { width: 40px; height: 40px; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 16px; color: #95989e; flex-shrink: 0; }
.dl-info { flex: 1; min-width: 0; }
.dl-name { font-size: 13px; color: #fff; }
.dl-meta { font-size: 12px; color: #95989e; margin-top: 2px; }
.dl-status { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; min-width: 60px; }
.dl-status-top { display: flex; align-items: center; gap: 6px; }
.dl-success { font-size: 12px; color: #4caf50; font-weight: 500; }
.dl-fail { font-size: 12px; color: #f44336; font-weight: 500; }
.dl-resource { font-size: 11px; color: #95989e; }
.dl-time { font-size: 11px; color: #95989e; white-space: nowrap; }

/* Narrow screens: the side-by-side status column squeezes the title and
   description, so the resource count, state and time drop to their own line.
   The line is left un-indented and set smaller so both the resource text and
   the timestamp stay readable in the remaining width. */
@media (max-width: 768px) {
  .download-row { flex-wrap: wrap; row-gap: 2px; }
  .dl-info { flex: 1 1 calc(100% - 56px); }
  .dl-status { flex: 1 0 100%; flex-direction: row; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; margin-top: 2px; }
  .dl-status-top { min-width: 0; flex: 1; overflow: hidden; display: flex; align-items: center; gap: 6px; }
  .dl-resource { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; }
  .dl-success, .dl-fail { font-size: 10px; flex-shrink: 0; }
  .dl-time { font-size: 10px; flex-shrink: 0; }
}

</style>
