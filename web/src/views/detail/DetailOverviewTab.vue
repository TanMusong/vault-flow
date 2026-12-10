<template>
  <div class="detail-overview">
    <div class="detail-overview-left">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title" v-t="'detail.task_status'"></h3>
        </div>
        <div class="detail-stats-grid">
          <div class="detail-stat-item">
            <div class="detail-stat-label" v-t="'detail.status_label'"></div>
            <div class="detail-stat-value" :style="{ color: task.last_state === 2 ? '#ff9800' : '#4caf50' }">{{ task.last_state === 2 ? t('status.login_expired') : t('status.normal') }}</div>
            <i class="detail-stat-icon" :class="task.last_state === 2 ? 'fa-solid fa-user-lock' : 'fa-solid fa-circle-check'" :style="{ color: task.last_state === 2 ? '#ff9800' : '#4caf50' }"></i>
          </div>
          <div v-if="!task.paused && task.last_state !== 2" class="detail-stat-item">
            <div class="detail-stat-label" v-t="'detail.run_label'"></div>
            <div class="detail-stat-value" :style="{ color: isDownloading ? '#1d9bf0' : task?.run_state === 2 ? '#ff9800' : '#95989e' }">
              {{ isDownloading ? t('detail.running') : task?.run_state === 2 ? t('status.waiting') : t('detail.idle') }}
              <span v-if="!isDownloading && task?.run_state !== 2 && countdownText" class="detail-countdown">{{ countdownText }}</span>
            </div>
            <i class="detail-stat-icon" :class="isDownloading ? 'fa-solid fa-bolt' : task?.run_state === 2 ? 'fa-solid fa-clock' : 'fa-solid fa-clock'" :style="{ color: isDownloading ? '#1d9bf0' : task?.run_state === 2 ? '#ff9800' : '#555' }"></i>
          </div>
          <div class="detail-stat-item">
            <div class="detail-stat-label" v-t="'detail.works_label'"></div>
            <div class="detail-stat-value">{{ task.downloadCount }}</div>
            <i class="detail-stat-icon fa-solid fa-download" style="color:#555"></i>
          </div>
          <div class="detail-stat-item">
            <div class="detail-stat-label" v-t="'detail.size_label'"></div>
            <div class="detail-stat-value">{{ formatSize(task.totalSize) }}</div>
            <i class="detail-stat-icon fa-solid fa-hard-drive" style="color:#555"></i>
          </div>
        </div>
      </div>
      <div class="card detail-overview-info">
        <div class="card-header">
          <h3 class="card-title" v-t="'detail.info_title'"></h3>
        </div>
        <div class="config-list">
          <div class="config-item"><span class="config-label" v-t="'detail.info_task_name'"></span><span class="config-value">{{ task.name }}</span></div>
          <div class="config-item"><span class="config-label" v-t="'detail.info_task_id'"></span><span class="config-value config-value-mono">{{ task.id }}</span></div>
          <div class="config-item"><span class="config-label" v-t="'detail.info_provider'"></span><span class="config-value config-value-site"><img :src="'/api/providers/' + task.site + '/icon'" class="config-site-icon"> {{ providerName }} ({{ task.site }})</span></div>
          <div class="config-item"><span class="config-label" v-t="'detail.info_site'"></span><span class="config-value">{{ siteName }}</span></div>
          <div class="config-item"><span class="config-label" v-t="'detail.info_interval'"></span><span class="config-value">{{ formatInterval(task.interval) }}</span></div>
        </div>
      </div>
    </div>
    <div class="card detail-overview-downloads">
      <div class="card-header">
        <h3 class="card-title" v-t="'nav.recent_downloads'"></h3>
        <a class="card-link" href="#" @click.prevent="emit('show-downloads')" v-t="'nav.view_all'"></a>
      </div>
      <div class="download-list">
        <div v-if="overviewDownloads.length === 0" class="empty-downloads" v-t="'empty.no_downloads'"></div>
        <DownloadRow v-for="d in overviewDownloads" :key="d.post_id" :download="d" @select="emit('select-download', d)" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t, localizedName } from '../../locales/index';
import { useNow } from '../../composables/useNow';
import { formatSize, formatInterval, taskCountdownText } from '../../composables/taskDisplay';
import DownloadRow from '../../components/DownloadRow.vue';

const props = defineProps<{
  task: any;
  provider: any;
  downloads: any[];
}>();

const emit = defineEmits<{
  'select-download': [d: any];
  'show-downloads': [];
}>();

const now = useNow();

const overviewDownloads = computed(() => {
  return props.downloads
    .filter(d => d.state !== 3 && d.state !== 0)
    .slice(0, 10);
});

const isDownloading = computed(() => {
  if (!props.task || props.task.paused) return false;
  return props.task.run_state === 1;
});

const countdownText = computed(() => (props.task ? taskCountdownText(props.task, now.value) : ''));

const providerName = computed(() => {
  const p = props.provider;
  if (!p) return props.task?.site || '';
  return p.name ? localizedName(p.name) : (props.task?.site || '');
});

const siteName = computed(() => {
  const p = props.provider;
  if (!p) return props.task?.site || '';
  return p.site ? localizedName(p.site) : (props.task?.site || '');
});
</script>
