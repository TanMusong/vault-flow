<template>
  <div v-if="uploading" class="provider-overlay">
    <div class="provider-dialog">
      <div class="provider-title">{{ t('provider.installing') }}</div>
      <div class="provider-progress-bar indeterminate">
        <div class="provider-progress-fill"></div>
      </div>
    </div>
  </div>
  <div v-if="error" class="provider-error-toast" @click="emit('dismiss-error')">
    <i class="fa-solid fa-circle-exclamation"></i>
    <span>{{ error }}</span>
  </div>
  <div v-if="noProvidersVisible" class="no-providers-toast" @click="emit('dismiss-no-providers')">
    <i class="fa-solid fa-circle-info"></i>
    <span>{{ noProvidersMessage }}</span>
  </div>
</template>

<script setup lang="ts">
import { t } from '../locales/index';

defineProps<{
  uploading: boolean;
  error: string;
  noProvidersVisible: boolean;
  noProvidersMessage: string;
}>();

const emit = defineEmits<{
  'dismiss-error': [];
  'dismiss-no-providers': [];
}>();
</script>
