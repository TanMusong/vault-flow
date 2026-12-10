<template>
  <div v-if="task">
    <div class="card detail-tabs-card">
      <div class="detail-tabs">
        <button v-for="tab in tabs" :key="tab.key" class="detail-tab" :class="{ active: activeTab === tab.key }" @click="activeTab = tab.key">
          {{ t(tab.label) }}
        </button>
      </div>
    </div>

    <!-- v-show keeps tab state (unsaved config edits) alive across switches,
         matching the old single-component tab panes. -->
    <DetailOverviewTab
      v-show="activeTab === 'overview'"
      :task="task"
      :provider="providerMap[task.site]"
      :downloads="downloads"
      @select-download="selectedDownload = $event"
      @show-downloads="activeTab = 'downloads'"
    />

    <DetailDownloadsTab
      v-show="activeTab === 'downloads'"
      :downloads="downloads"
      :has-more="hasMore"
      @select-download="selectedDownload = $event"
      @load-more="loadMore"
      @clear="clearDownloads"
    />

    <DetailConfigTab v-show="activeTab === 'config'" :task="task" :provider="providerMap[task.site]" />

    <DetailLogsTab v-show="activeTab === 'logs'" :logs="taskLogs" />
  </div>
  <div v-if="taskLoading" class="empty-state" v-t="'empty.loading'"></div>
  <div v-else-if="!task" class="empty-state"><p>Task not found</p></div>

  <DownloadDetailOverlay :download="selectedDownload" @close="selectedDownload = null" />
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { t } from '../locales/index';
import { useEventStream } from '../composables/useEventStream';
import { applyApiProgress, applyProgressEvent } from '../composables/taskDisplay';
import DetailOverviewTab from './detail/DetailOverviewTab.vue';
import DetailDownloadsTab from './detail/DetailDownloadsTab.vue';
import DetailConfigTab from './detail/DetailConfigTab.vue';
import DetailLogsTab from './detail/DetailLogsTab.vue';
import DownloadDetailOverlay from '../components/DownloadDetailOverlay.vue';

const route = useRoute();
const task = ref<any>(null);
const taskLoading = ref(true);
const downloads = ref<any[]>([]);
const totalDownloads = ref(0);
const offset = ref(0);
const activeTab = ref('overview');
const taskLogs = ref<any[]>([]);
const providerMap = ref<Record<string, any>>({});
const selectedDownload = ref<any>(null);

const tabs = [
  { key: 'overview', label: 'detail.tab_overview' },
  { key: 'downloads', label: 'detail.tab_downloads' },
  { key: 'config', label: 'detail.tab_config' },
  { key: 'logs', label: 'detail.tab_logs' },
];

const hasMore = computed(() => downloads.value.length < totalDownloads.value);

async function loadTask() {
  const id = route.params.id as string;
  try {
    const [taskRes, providersRes] = await Promise.all([
      fetch(`/api/tasks/${id}`),
      fetch('/api/providers'),
    ]);
    if (taskRes.ok) task.value = await taskRes.json();
    // Run progress is server-authoritative — restores after a page refresh.
    if (task.value) applyApiProgress([task.value]);
    const providers = await providersRes.json();
    const map: Record<string, any> = {};
    for (const p of providers) { map[p.id] = p; }
    providerMap.value = map;
  } catch (e) {}
  taskLoading.value = false;
}

const PAGE_SIZE = 20;

async function loadDownloads(append = false) {
  const id = route.params.id as string;
  try {
    // A refresh must not move the window: refetch from the start with however
    // many rows are already on screen, otherwise the pages loaded via
    // "load more" get dropped and the list shifts under the user.
    const reqOffset = append ? offset.value : 0;
    const reqLimit = append ? PAGE_SIZE : Math.max(downloads.value.length, PAGE_SIZE);
    const res = await fetch(`/api/downloads?taskId=${id}&offset=${reqOffset}&limit=${reqLimit}`);
    const data = await res.json();
    totalDownloads.value = data.total;
    const items = data.items.map((d: any) => ({ ...d, _open: d.state === 3 || d.state === 0 }));
    if (append) downloads.value.push(...items);
    else downloads.value = items;
    offset.value = downloads.value.length;
  } catch (e) {}
}

function loadMore() {
  loadDownloads(true);
}

async function clearDownloads() {
  const id = route.params.id as string;
  await fetch(`/api/tasks/${id}/downloads`, { method: 'DELETE' });
  downloads.value = [];
  totalDownloads.value = 0;
}

async function loadTaskLogs() {
  const id = route.params.id as string;
  try {
    const res = await fetch(`/api/tasks/${id}/logs?limit=100`);
    const data = await res.json();
    taskLogs.value = data.items;
  } catch (e) {}
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Collapse a burst of progress events into a single reload. While a task is
 * downloading, `download:progress` fires once per file and reloading the whole
 * list on each one starves the UI.
 */
function scheduleDownloadsRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    loadDownloads();
  }, 500);
}

useEventStream({
  'task:started': () => { loadTask(); },
  'task:completed': () => { loadTask(); loadDownloads(); },
  'task:failed': () => { loadTask(); loadDownloads(); },
  'task:paused': () => { loadTask(); },
  'download:added': () => { loadDownloads(); loadTask(); },
  'download:progress': () => { scheduleDownloadsRefresh(); },
  'task:progress': (data) => {
    if (data.taskId === route.params.id && task.value) {
      applyProgressEvent([task.value], data);
    }
  },
});

onMounted(() => {
  loadTask();
  loadDownloads();
});

watch(() => route.params.id, () => {
  offset.value = 0;
  downloads.value = [];
  activeTab.value = 'overview';
  loadTask();
  loadDownloads();
  taskLogs.value = [];
});

watch(activeTab, (tab) => {
  if (tab === 'logs' && taskLogs.value.length === 0) loadTaskLogs();
  if (tab === 'downloads' && downloads.value.length === 0) loadDownloads();
});

onUnmounted(() => {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
});
</script>

<style>
.detail-overview { display: grid; grid-template-columns: 1fr 2fr; gap: 16px; margin-bottom: 16px; align-items: start; overflow: hidden; }
@media (max-width: 768px) { .detail-overview { grid-template-columns: 1fr; }
  .detail-overview > * { min-width: 0; }
}
.detail-overview-left { display: flex; flex-direction: column; }
.detail-overview-downloads { overflow: hidden; }
.detail-overview-info .config-list { max-height: 400px; overflow-y: auto; }
.config-value-mono { font-family: monospace; font-size: 11px; word-break: break-all; }
.config-value-site { display: flex; align-items: center; gap: 8px; }
.config-site-icon { width: 20px; height: 20px; border-radius: 4px; object-fit: contain; }
.detail-info-top { display: flex; align-items: center; gap: 16px; padding-bottom: 16px; }
.detail-site-icon { width: 64px; height: 64px; border-radius: 16px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.detail-site-icon-img { width: 44px; height: 44px; object-fit: contain; }
.detail-user-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.detail-user-name { font-size: 18px; font-weight: 600; color: #fff; }
.detail-user-id { font-size: 12px; color: #95989e; }
.detail-user-tags { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
.detail-tag { font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 500; background: rgba(149,152,158,0.15); color: #95989e; }
.detail-stats-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; flex: 1; min-width: 200px; }
.detail-stat-item { display: flex; flex-direction: column; gap: 2px; padding: 12px; background: rgba(149,152,158,0.06); border: 1px solid #1e2226; border-radius: 10px; position: relative; }
.detail-stat-label { font-size: 11px; color: #95989e; }
.detail-stat-value { font-size: 14px; font-weight: 600; color: #fff; }
.detail-stat-icon { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); font-size: 20px; opacity: 0.5; }
.detail-countdown { font-size: 11px; font-weight: 400; margin-left: 4px; }
.detail-actions { display: flex; gap: 8px; }
.downloads-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.downloads-header h3 { font-size: 14px; font-weight: 500; color: #aaa; }
.download-row { display: flex; align-items: center; gap: 16px; padding: 12px 16px; border-bottom: 1px solid #1e2226; border-radius: 8px; cursor: pointer; transition: background 0.15s; }
.download-row:hover { background: rgba(149,152,158,0.06); }
.download-row:last-child { border-bottom: none; }
.dl-icon { width: 40px; height: 40px; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 16px; color: #95989e; flex-shrink: 0; }
.dl-info { flex: 1; min-width: 0; }
.dl-name { font-size: 13px; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dl-meta { font-size: 12px; color: #95989e; margin-top: 2px; }
.dl-status { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
.dl-status-top { display: flex; align-items: center; gap: 6px; }
.dl-success { font-size: 12px; color: #4caf50; font-weight: 500; }
.dl-fail { font-size: 12px; color: #f44336; font-weight: 500; }
.dl-downloading { font-size: 12px; color: #ff9800; font-weight: 500; }
.dl-resource { font-size: 11px; color: #95989e; }
.dl-time { font-size: 11px; color: #95989e; }
.empty-downloads { text-align: center; padding: 40px; color: #555; font-size: 13px; }
.load-more { text-align: center; padding: 12px; }

.detail-tabs-card { padding: 0 16px 0; }
.detail-tabs { display: flex; gap: 0; overflow-x: auto; }
.detail-tab { flex: none; width: 100px; padding: 12px 0; border: none; border-bottom: 2px solid transparent; background: transparent; color: #95989e; font-size: 13px; font-weight: 500; cursor: pointer; text-align: center; transition: color 0.15s, border-color 0.15s; }
.detail-tab:hover { color: #fff; }
.detail-tab.active { color: #3b82f6; border-bottom-color: #3b82f6; }

.config-list { display: flex; flex-direction: column; }
.config-item { display: flex; justify-content: space-between; align-items: center; padding: 10px 0; border-bottom: 1px solid #1e2226; }
.config-item:last-child { border-bottom: none; }

.config-label { font-size: 12px; color: #95989e; }
.config-value { font-size: 13px; color: #fff; }
.config-input { background: transparent; border: none; border-bottom: 1px solid #282828; border-radius: 0; color: #fff; font-size: 13px; padding: 4px 2px; max-width: 200px; width: 100%; text-align: right; outline: none; }
.config-input:focus { border-bottom-color: #3b82f6; }
.config-input[readonly] { color: #666; cursor: default; }
.config-input-wrap { display: inline-flex; align-items: baseline; }
.config-input-unit { font-size: 13px; color: #95989e; margin-left: 2px; white-space: nowrap; }
textarea.config-input { max-width: 200px; width: 100%; resize: vertical; font-family: monospace; text-align: left; }
select.config-input { max-width: 200px; width: 100%; text-align: right; appearance: none; cursor: pointer; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='%23666' viewBox='0 0 16 16'%3E%3Cpath d='M8 11L3 6h10z'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 8px center; padding-right: 28px; }
select.config-input option { background: #0b0d10; color: #fff; }
select.config-input:disabled { color: #666; cursor: default; opacity: 0.7; }
.config-sub { padding-left: 20px; }
.toggle-row { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 4px 0; }
.toggle-switch { position: relative; width: 36px; height: 20px; background: #2a2d31; border-radius: 10px; transition: background 0.2s; flex-shrink: 0; }
.toggle-switch.on { background: #3175f0; }
.toggle-thumb { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; background: #fff; border-radius: 50%; transition: transform 0.2s; }
.toggle-switch.on .toggle-thumb { transform: translateX(16px); }
.config-actions { display: flex; gap: 8px; margin-top: 16px; padding-top: 16px; border-top: 1px solid #1e2226; }
.confirm-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; padding: 24px; width: 360px; max-width: 90vw; }
.confirm-text { font-size: 15px; color: #fff; margin-bottom: 16px; text-align: center; }
.confirm-actions { display: flex; gap: 8px; justify-content: flex-end; }

.logs-list { display: flex; flex-direction: column; }
.log-entry { padding: 8px 0; border-bottom: 1px solid #1e2226; font-size: 12px; font-family: monospace; display: flex; gap: 10px; align-items: flex-start; }
.log-entry:last-child { border-bottom: none; }
.log-level-bg-error { color: #f44336; }
.log-level-bg-warn { color: #ff9800; }
.log-level-bg-info { color: #1d9bf0; }
.log-time { opacity: 0.6; min-width: 140px; flex-shrink: 0; }
.log-message { word-break: break-all; }

.dl-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 100; backdrop-filter: blur(4px); }
.dl-overlay-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; width: 90%; max-width: 1100px; max-height: 90vh; display: flex; overflow: hidden; position: relative; }
@media (max-width: 768px) { .dl-overlay-card { flex-direction: column; width: 95%; max-height: 90vh; } .dl-overlay-layout { flex-direction: column; height: 100%; } .dl-overlay-preview { flex: 1; min-height: 0; max-height: calc(90vh - 200px); } .dl-overlay-info { flex: none; } }
.dl-overlay-close { position: absolute; top: 12px; right: 12px; background: rgba(0,0,0,0.5); border: none; color: #fff; font-size: 18px; width: 32px; height: 32px; border-radius: 50%; cursor: pointer; z-index: 1; display: flex; align-items: center; justify-content: center; }
.dl-overlay-close:hover { background: rgba(255,255,255,0.2); }
.dl-overlay-layout { display: flex; width: 100%; }
.dl-overlay-preview { flex: 2; background: #0b0d10; display: flex; align-items: center; justify-content: center; min-width: 0; min-height: 0; overflow: hidden; position: relative; }
.dl-preview-media { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; }
.dl-preview-media img, .dl-preview-media video { max-width: 100%; max-height: 100%; object-fit: contain; }
.dl-arrow { position: absolute; top: 50%; transform: translateY(-50%); background: rgba(0,0,0,0.5); border: none; color: #fff; font-size: 20px; width: 40px; height: 40px; border-radius: 50%; cursor: pointer; display: flex; align-items: center; justify-content: center; z-index: 2; transition: background 0.15s; }
.dl-arrow:hover { background: rgba(0,0,0,0.8); }
.dl-arrow-left { left: 12px; }
.dl-arrow-right { right: 12px; }
.dl-counter { position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); background: rgba(0,0,0,0.5); color: #fff; font-size: 12px; padding: 4px 10px; border-radius: 12px; z-index: 2; }
.dl-preview-loading, .dl-preview-failed { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; color: #555; font-size: 48px; }
.dl-spinner { width: 48px; height: 48px; border: 3px solid #333; border-top-color: #ff9800; border-radius: 50%; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.dl-overlay-info { flex: 1; padding: 24px; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dl-overlay-title { font-size: 16px; font-weight: 600; color: #fff; }
.dl-overlay-url { font-size: 11px; color: #3b82f6; word-break: break-all; }
.dl-overlay-url a { color: #3b82f6; text-decoration: none; }
.dl-overlay-url a:hover { text-decoration: underline; }
.dl-overlay-desc { font-size: 13px; color: #95989e; line-height: 1.5; }
.dl-overlay-meta { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; padding-top: 12px; border-top: 1px solid #1e2226; }
.dl-meta-item { display: flex; justify-content: space-between; align-items: center; }
.dl-meta-label { font-size: 12px; color: #95989e; }
.dl-meta-value { font-size: 13px; color: #fff; }
.dl-meta-link { color: #3b82f6; cursor: pointer; text-decoration: underline; }
.json-viewer { padding: 24px; font-size: 12px; font-family: monospace; color: #ccc; white-space: pre-wrap; word-break: break-all; line-height: 1.5; overflow-y: auto; }
.json-overlay-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; width: 70%; max-width: 900px; max-height: 80vh; display: flex; flex-direction: column; overflow: hidden; position: relative; }
.json-overlay-header { position: relative; height: 0; }
.json-overlay-header .dl-overlay-close { position: absolute; top: 8px; right: 8px; }
</style>
