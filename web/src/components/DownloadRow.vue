<template>
  <div class="download-row" @click="emit('select')">
    <div class="dl-icon" :style="{ background: 'rgba(149,152,158,0.1)' }">
      <i :class="downloadIcon(download)"></i>
    </div>
    <div class="dl-info">
      <div class="dl-name">{{ download.author || 'Unknown' }}</div>
      <div class="dl-meta">{{ download.desc || 'No description' }}</div>
    </div>
    <div class="dl-status">
      <div class="dl-status-top">
        <span class="dl-resource">{{ resourceText(download) }}</span>
        <div :class="download.state === 1 ? 'dl-success' : download.state === 2 ? 'dl-fail' : 'dl-downloading'">
          {{ download.state === 1 ? t('status.completed') : download.state === 2 ? t('status.failed') : t('status.downloading') }}
        </div>
      </div>
      <div class="dl-time">{{ formatTime(download.created_at) }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '../locales/index';
import { downloadIcon, resourceText, formatTime } from '../composables/taskDisplay';

defineProps<{
  download: {
    author?: string;
    desc?: string;
    state: number;
    created_at: string;
    files?: { type?: string }[];
  };
}>();

const emit = defineEmits<{
  select: [];
}>();
</script>
