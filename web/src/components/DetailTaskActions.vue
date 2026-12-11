<template>
  <div v-if="route.name === 'detail' && detailTask" class="detail-top-actions">
    <template v-if="detailTask.last_state === 2">
      <button class="btn btn-primary" @click="showLoginDialog = true">
        <i class="fa-solid fa-key"></i>
        <span v-t="'btn.login'"></span>
      </button>
      <!-- Same behaviour as 立即执行: re-runs the task so a network blip that
           faked a login failure clears without re-entering cookies. -->
      <button class="btn btn-gray" @click="runDetailTask" :disabled="isDetailDownloading">
        <i class="fa-solid fa-rotate-right"></i>
        <span v-t="'btn.retry'"></span>
      </button>
    </template>
    <template v-else>
      <button class="btn btn-primary" @click="runDetailTask" :disabled="isDetailDownloading">
        <i class="fa-solid fa-play"></i>
        <span v-t="'btn.run_now'"></span>
      </button>
      <button class="btn btn-gray" @click="toggleDetailPause">
        <i :class="detailTask.paused ? 'fa-solid fa-toggle-on' : 'fa-solid fa-toggle-off'"></i>
        <span>{{ detailTask.paused ? t('btn.resume') : t('btn.pause') }}</span>
      </button>
    </template>
  </div>
  <LoginDialog v-if="detailTask" :visible="showLoginDialog" :task="detailTask" @close="showLoginDialog = false" @logged-in="onLoggedIn" />
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router';
import { t } from '../locales/index';
import LoginDialog from './LoginDialog.vue';
import { useDetailTask } from '../composables/useDetailTask';

const route = useRoute();
const {
  detailTask,
  showLoginDialog,
  isDetailDownloading,
  runDetailTask,
  toggleDetailPause,
  onLoggedIn,
} = useDetailTask();
</script>
