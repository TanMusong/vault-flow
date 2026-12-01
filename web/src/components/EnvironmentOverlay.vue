<template>
  <div class="env-overlay">
    <div class="env-card">
      <img class="env-logo" src="/icon.png" alt="Vault Flow">
      <h1 class="env-title">{{ t('env.title') }}</h1>
      <p class="env-desc">{{ status.message || t('env.desc') }}</p>

      <template v-if="status.state === 'downloading'">
        <div class="env-bar">
          <div class="env-bar-fill" :style="{ width: (status.percent || 0) + '%' }"></div>
        </div>
        <div class="env-percent">{{ status.percent || 0 }}%</div>
      </template>

      <button v-else class="env-button" :disabled="submitting" @click="download">
        {{ buttonLabel }}
      </button>

      <div class="env-error" v-if="status.state === 'failed' && status.message">{{ status.message }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { t } from '../locales/index';

interface EnvironmentStatus {
  ready: boolean;
  state: 'ready' | 'missing' | 'downloading' | 'failed';
  percent?: number;
  message?: string;
}

const emit = defineEmits<{ (e: 'ready'): void }>();

const status = ref<EnvironmentStatus>({ ready: false, state: 'missing' });
const submitting = ref(false);
let pollTimer: ReturnType<typeof setTimeout> | null = null;

const buttonLabel = computed(() => {
  if (submitting.value) return t('env.preparing');
  return status.value.state === 'failed' ? t('env.retry') : t('env.download');
});

async function poll() {
  try {
    const res = await fetch('/api/environment/status');
    const data = await res.json() as EnvironmentStatus;
    status.value = data;
    if (data.ready) {
      emit('ready');
      return;
    }
  } catch { /* server not accepting connections yet */ }
  pollTimer = setTimeout(poll, 1500);
}

async function download() {
  submitting.value = true;
  try {
    const res = await fetch('/api/environment/download', { method: 'POST' });
    const data = await res.json() as EnvironmentStatus;
    status.value = data;
  } catch {
    status.value = { ready: false, state: 'failed', message: t('env.failed') };
  } finally {
    submitting.value = false;
    if (!pollTimer) pollTimer = setTimeout(poll, 800);
  }
}

onMounted(() => { void poll(); });
onUnmounted(() => {
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
});
</script>

<style scoped>
.env-overlay {
  position: fixed;
  inset: 0;
  background: rgba(11, 13, 16, 0.72);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 200;
}

.env-card {
  width: 420px;
  max-width: calc(100vw - 48px);
  background: #14171a;
  border: 1px solid #16181b;
  border-radius: 12px;
  padding: 32px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
}

.env-logo {
  width: 56px;
  height: 56px;
  object-fit: contain;
}

.env-title {
  font-size: 16px;
  font-weight: 600;
  color: #fff;
  margin-top: 4px;
}

.env-desc {
  font-size: 12px;
  color: #95989e;
  line-height: 1.6;
  margin-bottom: 12px;
}

.env-bar {
  width: 100%;
  height: 8px;
  background: #1a1d21;
  border-radius: 4px;
  overflow: hidden;
}
.env-bar-fill {
  height: 100%;
  background: #3175f0;
  border-radius: 4px;
  transition: width 0.3s;
}
.env-percent {
  font-size: 12px;
  color: #95989e;
}

.env-button {
  width: 100%;
  margin-top: 8px;
  padding: 10px 16px;
  background: #3175f0;
  border: none;
  border-radius: 8px;
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
.env-button:hover { background: #4585ff; }
.env-button:disabled { opacity: 0.6; cursor: not-allowed; }

.env-error {
  color: #f44336;
  font-size: 12px;
  margin-top: 8px;
  word-break: break-all;
}
</style>
