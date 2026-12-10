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
