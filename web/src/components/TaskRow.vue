<template>
  <div class="task-row" @click="emit('open')">
    <div class="task-row-icon">
      <img :src="'/api/providers/' + task.site + '/icon'" class="task-row-icon-img">
    </div>
    <div class="task-row-info">
      <div class="task-row-name">{{ task.name }}</div>
      <div class="task-row-meta">
        <span>{{ siteName }}</span>
        <span v-if="task.interval" class="task-row-interval">{{ formatInterval(task.interval) }}</span>
      </div>
    </div>
    <div class="task-row-progress">
      <div class="task-row-status" :style="{ color: isDownloading ? '#4caf50' : task.last_state === 2 || task.run_state === 2 ? '#ff9800' : '#95989e' }">
        {{ isDownloading ? t('status.downloading') : task.last_state === 2 ? t('status.login_expired') : task.run_state === 2 ? t('status.waiting') : task.paused ? t('status.paused') : t('status.idle') }}
        <span v-if="!isDownloading && !task.paused && task.last_state !== 2 && task.next_run && task.run_state !== 2" class="task-row-countdown">{{ taskCountdownText(task, now) }}</span>
        <span v-if="isDownloading" class="task-row-progress-count">{{ task._progress && task._progress !== '0/0' ? task._progress : '' }}</span>
      </div>
      <div class="task-row-bar" :class="isDownloading ? 'active' : 'idle'">
        <div v-if="isDownloading" class="task-row-bar-fill" :style="{ width: progressPercent(task) }"></div>
      </div>
    </div>
    <div class="task-row-buttons">
      <span v-if="task.last_state !== 2" class="task-row-last-result success"><i class="fa-solid fa-check"></i> <span v-t="'status.normal'"></span></span>
      <span v-else class="task-row-last-result expired"><i class="fa-solid fa-user-lock"></i> <span v-t="'status.login_expired'"></span></span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../locales/index';
import { useNow } from '../composables/useNow';
import {
  isTaskDownloading,
  progressPercent,
  taskCountdownText,
  formatInterval,
  type TaskLike,
} from '../composables/taskDisplay';

const props = defineProps<{ task: TaskLike & Record<string, any>; siteName: string }>();
const emit = defineEmits<{ (e: 'open'): void }>();

const now = useNow();
const isDownloading = computed(() => isTaskDownloading(props.task));
</script>
