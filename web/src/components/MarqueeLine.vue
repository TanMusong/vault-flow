<template>
  <div class="marquee" ref="root">
    <div class="marquee-track" :class="{ scrolling: active }" :style="trackStyle">
      <span class="marquee-seg">{{ text }}</span>
      <span v-if="active" class="marquee-seg" aria-hidden="true">{{ text }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';

const props = withDefaults(defineProps<{ text: string; speed?: number; gap?: number }>(), {
  speed: 32,
  gap: 40,
});

const root = ref<HTMLElement | null>(null);
const scrolling = ref(false);
const segmentWidth = ref(0);
let observer: ResizeObserver | null = null;

const active = computed(() => scrolling.value && !!props.text);

// One segment is `text + gap`; the track holds two of them, so translating by
// exactly one segment width loops seamlessly.
const trackStyle = computed(() => {
  if (!active.value || !segmentWidth.value) return {};
  return { animationDuration: `${segmentWidth.value / props.speed}s` };
});

function measure() {
  const el = root.value;
  if (!el) return;
  // With a single segment laid out, scrollWidth is the untruncated text width.
  segmentWidth.value = el.scrollWidth + props.gap;
  scrolling.value = el.scrollWidth > el.clientWidth + 1;
}

onMounted(() => {
  measure();
  observer = new ResizeObserver(measure);
  if (root.value) observer.observe(root.value);
});

watch(() => props.text, async () => {
  await nextTick();
  measure();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});
</script>

<style scoped>
.marquee { overflow: hidden; white-space: nowrap; min-width: 0; }
.marquee-track { display: inline-flex; white-space: nowrap; will-change: transform; }
.marquee-track.scrolling { animation-name: marquee-slide; animation-timing-function: linear; animation-iteration-count: infinite; }
.marquee-seg { white-space: nowrap; padding-right: v-bind(gap + 'px'); }
@keyframes marquee-slide {
  from { transform: translateX(0); }
  to { transform: translateX(-50%); }
}
@media (prefers-reduced-motion: reduce) {
  .marquee-track.scrolling { animation: none; }
  /* Without the slide, fall back to truncation so the text is not hard-clipped. */
  .marquee-seg { display: block; overflow: hidden; text-overflow: ellipsis; padding-right: 0; }
}
</style>
