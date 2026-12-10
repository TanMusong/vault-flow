<template>
  <div class="card">
    <div class="downloads-header">
      <h3 v-t="'nav.downloads'"></h3>
      <button v-if="downloads.length > 0" class="btn btn-danger btn-sm" @click="emit('clear')"><i class="fa-solid fa-trash"></i> {{ t('btn.clear') }}</button>
    </div>
    <div class="download-list">
      <div v-if="downloads.length === 0" class="empty-downloads" v-t="'empty.no_downloads'"></div>
      <DownloadRow v-for="d in downloads" :key="d.post_id" :download="d" @select="emit('select-download', d)" />
      <div v-if="hasMore" class="load-more">
        <button class="btn btn-ghost btn-sm" @click="emit('load-more')">Load More</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '../../locales/index';
import DownloadRow from '../../components/DownloadRow.vue';

defineProps<{
  downloads: any[];
  hasMore: boolean;
}>();

const emit = defineEmits<{
  'select-download': [d: any];
  'load-more': [];
  clear: [];
}>();
</script>
