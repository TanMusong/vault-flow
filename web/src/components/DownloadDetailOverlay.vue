<template>
  <div v-if="download" class="dl-overlay" @click.self="emit('close')">
    <div class="dl-overlay-card" @click.stop>
      <button class="dl-overlay-close" @click="emit('close')"><i class="fa-solid fa-xmark"></i></button>
      <div class="dl-overlay-layout">
        <div class="dl-overlay-preview">
          <div v-if="download.state === 0 || download.state === 3" class="dl-preview-loading">
            <div class="dl-spinner"></div>
          </div>
          <div v-else-if="download.state === 2" class="dl-preview-failed">
            <i class="fa-solid fa-xmark"></i>
          </div>
          <template v-else-if="currentMedia">
            <button v-if="overlayFiles.length > 1 && mediaIndex > 0" class="dl-arrow dl-arrow-left" @click.stop="prevMedia"><i class="fa-solid fa-chevron-left"></i></button>
            <div class="dl-preview-media">
              <img v-if="currentMedia.type === 'image'" :src="'/api/tasks/' + route.params.id + '/preview/' + download.post_id + '/' + currentMedia.filename">
              <video v-else controls :src="'/api/tasks/' + route.params.id + '/preview/' + download.post_id + '/' + currentMedia.filename"></video>
            </div>
            <button v-if="overlayFiles.length > 1 && mediaIndex < overlayFiles.length - 1" class="dl-arrow dl-arrow-right" @click.stop="nextMedia"><i class="fa-solid fa-chevron-right"></i></button>
            <div v-if="overlayFiles.length > 1" class="dl-counter">{{ mediaIndex + 1 }} / {{ overlayFiles.length }}</div>
          </template>
          <div v-else class="dl-preview-failed">
            <i class="fa-solid fa-file"></i>
          </div>
        </div>
        <div class="dl-overlay-info">
          <h3 class="dl-overlay-title">{{ download.author || 'Unknown' }}</h3>
          <div class="dl-overlay-url" v-if="download.post_id"><a :href="safeUrl(getDownloadUrl(download))" target="_blank" rel="noopener noreferrer">{{ getDownloadUrl(download) }}</a></div>
          <p class="dl-overlay-desc">{{ download.desc || 'No description' }}</p>
          <div class="dl-overlay-meta">
            <div class="dl-meta-item"><span class="dl-meta-label" v-t="'overlay.download_time'"></span><span class="dl-meta-value">{{ formatTime(download.created_at) }}</span></div>
            <div class="dl-meta-item"><span class="dl-meta-label" v-t="'overlay.resources'"></span><span class="dl-meta-value">{{ download.files?.length || 0 }}</span></div>
            <div class="dl-meta-item"><span class="dl-meta-label" v-t="'overlay.total_size'"></span><span class="dl-meta-value">{{ formatSize(download.files?.reduce((s: number, f: any) => s + (f.fileSize || 0), 0) || 0) }}</span></div>
            <div class="dl-meta-item"><span class="dl-meta-label" v-t="'overlay.metadata'"></span><span class="dl-meta-value dl-meta-link" @click="showJson = true" v-t="'overlay.view'"></span></div>
          </div>
        </div>
      </div>
    </div>

    <!-- JSON Viewer Overlay -->
    <div v-if="showJson" class="dl-overlay" @click.self="showJson = false">
      <div class="json-overlay-card" @click.stop>
        <div class="json-overlay-header"><button class="dl-overlay-close" @click="showJson = false"><i class="fa-solid fa-xmark"></i></button></div>
        <pre class="json-viewer">{{ jsonPreview }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { safeUrl } from '../utils';
import { formatSize, formatTime } from '../composables/taskDisplay';

const props = defineProps<{
  download: any | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const route = useRoute();
const mediaIndex = ref(0);
const showJson = ref(false);

// Opening another download starts at its first frame (same as the old
// openDownloadDetail); the metadata viewer is deliberately left untouched.
watch(() => props.download, () => {
  mediaIndex.value = 0;
});

const jsonPreview = computed(() => {
  if (!props.download) return '';
  const raw = props.download.data_json?.raw;
  return raw ? JSON.stringify(raw, null, 2) : 'No metadata available';
});

const overlayFiles = computed(() => {
  if (!props.download?.files) return [];
  return props.download.files.filter((f: any) => f.fileStatus === 'success');
});
const currentMedia = computed(() => {
  return overlayFiles.value[mediaIndex.value] || null;
});
function prevMedia() { if (mediaIndex.value > 0) mediaIndex.value--; }
function nextMedia() { if (mediaIndex.value < overlayFiles.value.length - 1) mediaIndex.value++; }

function getDownloadUrl(d: any) {
  const dj = d.data_json || {};
  if (dj.detailUrl) return dj.detailUrl;
  return '#';
}
</script>
