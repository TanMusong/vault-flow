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
            <div v-if="mediaVisible" class="dl-preview-media">
              <img v-if="currentMedia.type === 'image'" :src="previewUrl(String(download.taskId), String(download.post_id), currentMedia.filename)">
              <video v-else controls :src="previewUrl(String(download.taskId), String(download.post_id), currentMedia.filename)"></video>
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
import { ref, computed, watch, nextTick } from 'vue';
import { safeUrl, previewUrl } from '../utils';
import { formatSize, formatTime } from '../composables/taskDisplay';

const props = defineProps<{
  download: any | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const mediaIndex = ref(0);
const mediaVisible = ref(true);
const showJson = ref(false);

/**
 * Unmount the current media before showing the next one. Reusing a single
 * <img>/<video> keeps the stale frame on screen until the next file decodes,
 * which reads as lag when flipping through resources.
 */
async function swapMedia(update: () => void) {
  mediaVisible.value = false;
  update();
  await nextTick();
  mediaVisible.value = true;
}

// Opening another download starts at its first frame (same as the old
// openDownloadDetail); the metadata viewer is deliberately left untouched.
watch(() => props.download, () => {
  swapMedia(() => { mediaIndex.value = 0; });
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
function prevMedia() { if (mediaIndex.value > 0) swapMedia(() => mediaIndex.value--); }
function nextMedia() { if (mediaIndex.value < overlayFiles.value.length - 1) swapMedia(() => mediaIndex.value++); }

function getDownloadUrl(d: any) {
  const dj = d.data_json || {};
  if (dj.detailUrl) return dj.detailUrl;
  return '#';
}
</script>

<style>
.dl-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 100; backdrop-filter: blur(4px); }
.dl-overlay-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; width: 90%; max-width: 1100px; max-height: 90vh; display: flex; overflow: hidden; position: relative; }
.dl-overlay-close { position: absolute; top: 12px; right: 12px; background: rgba(0,0,0,0.5); border: none; color: #fff; font-size: 18px; width: 32px; height: 32px; border-radius: 50%; cursor: pointer; z-index: 1; display: flex; align-items: center; justify-content: center; }
.dl-overlay-close:hover { background: rgba(255,255,255,0.2); }
.dl-overlay-layout { display: flex; width: 100%; min-height: 0; }
/* stretch (not center) so .dl-preview-media gets a definite height and the
   media's max-height:100% can shrink it instead of being clipped */
.dl-overlay-preview { flex: 2; background: #0b0d10; display: flex; align-items: stretch; min-width: 0; min-height: 0; overflow: hidden; position: relative; }
.dl-preview-media { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; }
.dl-preview-media img, .dl-preview-media video { max-width: 100%; max-height: 90vh; object-fit: contain; }
.dl-arrow { position: absolute; top: 50%; transform: translateY(-50%); background: rgba(0,0,0,0.5); border: none; color: #fff; font-size: 20px; width: 40px; height: 40px; border-radius: 50%; cursor: pointer; display: flex; align-items: center; justify-content: center; z-index: 2; transition: background 0.15s; }
.dl-arrow:hover { background: rgba(0,0,0,0.8); }
.dl-arrow-left { left: 12px; }
.dl-arrow-right { right: 12px; }
.dl-counter { position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); background: rgba(0,0,0,0.5); color: #fff; font-size: 12px; padding: 4px 10px; border-radius: 12px; z-index: 2; }
.dl-preview-loading, .dl-preview-failed { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; color: #555; font-size: 48px; }
.dl-spinner { width: 48px; height: 48px; border: 3px solid #333; border-top-color: #ff9800; border-radius: 50%; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
/* min-height/max-height/overflow keep the info panel fully visible (scrollable
   when its content is taller than the card) instead of clipped */
.dl-overlay-info { flex: 1; padding: 24px; display: flex; flex-direction: column; gap: 12px; min-width: 0; min-height: 0; max-height: 90vh; overflow-y: auto; }
.dl-overlay-title { font-size: 16px; font-weight: 600; color: #fff; }
.dl-overlay-url { font-size: 11px; color: #3b82f6; word-break: break-all; }
.dl-overlay-url a { color: #3b82f6; text-decoration: none; }
.dl-overlay-url a:hover { text-decoration: underline; }
.dl-overlay-desc { font-size: 13px; color: #95989e; line-height: 1.5; }
.dl-overlay-meta { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; padding-top: 12px; border-top: 1px solid #1e2226; }
.dl-meta-item { display: flex; justify-content: space-between; align-items: center; }
.dl-meta-label { font-size: 12px; color: #95989e; }
.dl-meta-value { font-size: 13px; color: #fff; }
.dl-meta-link { color: #3b82f6; cursor: pointer; text-decoration: underline; }
.json-viewer { padding: 24px; font-size: 12px; font-family: monospace; color: #ccc; white-space: pre-wrap; word-break: break-all; line-height: 1.5; overflow-y: auto; }
.json-overlay-card { background: #14171a; border: 1px solid #16181b; border-radius: 12px; width: 70%; max-width: 900px; max-height: 80vh; display: flex; flex-direction: column; overflow: hidden; position: relative; }
.json-overlay-header { position: relative; height: 0; }
.json-overlay-header .dl-overlay-close { position: absolute; top: 8px; right: 8px; }
@media (max-width: 768px) {
  .dl-overlay-card { flex-direction: column; width: 95%; }
  .dl-overlay-layout { flex-direction: column; min-height: 0; }
  .dl-overlay-preview { flex: 1 1 auto; min-height: 0; }
  /* the info panel keeps its natural height up to 50vh (scrolls beyond) so it
     is never pushed off the card; the media absorbs the remaining space */
  .dl-overlay-info { flex: 0 0 auto; max-height: 50vh; overflow-y: auto; }
  .dl-preview-media img, .dl-preview-media video { max-height: 100%; }
}
</style>
