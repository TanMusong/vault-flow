<template>
  <div class="bootstrap-screen">
    <div class="bootstrap-center">
      <img class="bootstrap-logo" src="/icon.png" alt="Vault Flow">
      <div class="bootstrap-brand">
        <span class="bootstrap-brand-vault">Vault</span>
        <span class="bootstrap-brand-flow">Flow</span>
      </div>
      <div class="bootstrap-tip" :class="{ error: !!status?.error }">
        <span class="bootstrap-tip-text">{{ tip }}</span>
        <span v-if="!status?.error" class="bootstrap-dots"><i>.</i><i>.</i><i>.</i></span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../locales/index';
import type { BootstrapStatus } from '../utils';

const props = defineProps<{ status: BootstrapStatus | null }>();

const tip = computed(() => {
  if (props.status?.error) return `${t('init.error')}: ${props.status.error}`;
  if (props.status?.current) return t(`init.${props.status.current}`);
  return t('init.starting');
});
</script>

<style scoped>
.bootstrap-screen {
  position: fixed;
  inset: 0;
  background: #0b0d10;
  display: flex;
  align-items: center;
  justify-content: center;
}

.bootstrap-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.bootstrap-logo {
  width: 72px;
  height: 72px;
  object-fit: contain;
  animation: bootstrap-breathe 2.4s ease-in-out infinite;
}

.bootstrap-brand {
  font-size: 22px;
  font-weight: 600;
  letter-spacing: 0.5px;
  margin-top: 4px;
}

.bootstrap-brand-vault { color: #fff; }
.bootstrap-brand-flow { color: #3175f0; }

.bootstrap-tip {
  margin-top: 16px;
  font-size: 13px;
  color: #95989e;
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 20px;
}

.bootstrap-tip.error { color: #f44336; }

.bootstrap-dots i {
  font-style: normal;
  animation: bootstrap-dot 1.2s ease-in-out infinite;
}
.bootstrap-dots i:nth-child(2) { animation-delay: 0.2s; }
.bootstrap-dots i:nth-child(3) { animation-delay: 0.4s; }

@keyframes bootstrap-breathe {
  0%, 100% { transform: scale(1); opacity: 0.92; }
  50% { transform: scale(1.04); opacity: 1; }
}

@keyframes bootstrap-dot {
  0%, 60%, 100% { opacity: 0.2; }
  30% { opacity: 1; }
}
</style>
