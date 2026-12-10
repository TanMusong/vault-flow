<template>
  <div class="card">
    <div class="logs-list">
      <div v-if="logs.length === 0" class="empty-downloads" v-t="'empty.no_logs'"></div>
      <div v-for="log in logs" :key="log.id" class="log-entry" :class="'log-level-bg-' + log.level">
        <span class="log-time">{{ formatTime(log.time) }}</span>
        <span class="log-message">{{ log.message }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { formatTime } from '../../composables/taskDisplay';

defineProps<{
  logs: { id: number; level: string; time: string; message: string }[];
}>();
</script>
