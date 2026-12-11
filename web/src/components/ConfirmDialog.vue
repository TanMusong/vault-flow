<template>
  <div v-if="visible" class="dl-overlay" @click.self="emit('cancel')">
    <div class="confirm-card" @click.stop>
      <p class="confirm-text">{{ message }}</p>
      <div class="confirm-actions">
        <button class="btn btn-ghost btn-sm" @click="emit('cancel')">{{ t('btn.cancel') }}</button>
        <button class="btn btn-danger btn-sm" @click="emit('confirm')"><i class="fa-solid fa-trash"></i> {{ t('btn.delete') }}</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '../locales/index';

defineProps<{
  visible: boolean;
  message: string;
}>();

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();
</script>

<style>
/* Self-contained: the dialog must render correctly on any route without
   relying on view-level global styles. */
.dl-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 100; backdrop-filter: blur(4px); }
.confirm-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; padding: 24px; width: 360px; max-width: 90vw; }
.confirm-text { font-size: 15px; color: #fff; margin-bottom: 16px; text-align: center; }
.confirm-actions { display: flex; gap: 8px; justify-content: flex-end; }
</style>
