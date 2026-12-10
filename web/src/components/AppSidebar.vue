<template>
  <aside class="sidebar" :class="{ expanded: sidebarExpanded, animate: sidebarAnimate }">
    <div class="sidebar-logo" @click="toggleSidebar">
      <img src="/icon.png" class="sidebar-logo-icon" alt="Vault Flow">
      <span class="sidebar-logo-text"><span style="color:#fff;">Vault</span> <span style="color:#3175f0;">Flow</span></span>
    </div>
    <nav class="sidebar-nav">
      <router-link to="/" class="sidebar-nav-item" :class="{ active: route.path === '/' }">
        <i class="fa-solid fa-house"></i>
        <span v-show="sidebarExpanded" v-t="'nav.overview'"></span>
      </router-link>
      <router-link to="/tasks" class="sidebar-nav-item" :class="{ active: route.path === '/tasks' }">
        <i class="fa-solid fa-list-check"></i>
        <span v-show="sidebarExpanded" v-t="'nav.tasks'"></span>
      </router-link>
      <router-link to="/logs" class="sidebar-nav-item" :class="{ active: route.path === '/logs' }">
        <i class="fa-solid fa-scroll"></i>
        <span v-show="sidebarExpanded" v-t="'nav.logs'"></span>
      </router-link>
      <router-link to="/providers" class="sidebar-nav-item" :class="{ active: route.path === '/providers', 'has-update': providerHasUpdate }">
        <i class="fa-solid fa-database"></i>
        <span v-show="sidebarExpanded" class="sidebar-nav-text" v-t="'nav.providers'"></span>
      </router-link>
      <router-link to="/about" class="sidebar-nav-item" :class="{ active: route.path === '/about', 'has-update': coreHasUpdate }">
        <i class="fa-solid fa-circle-info"></i>
        <span v-show="sidebarExpanded" class="sidebar-nav-text" v-t="'nav.about'"></span>
      </router-link>
    </nav>
    <div class="sidebar-spacer"></div>
    <div v-if="sidebarExpanded && sidebarStats" class="sidebar-info">
      <div class="sidebar-info-status">
        <span class="sidebar-info-dot"></span>
        <span v-t="'sidebar.system_running'"></span>
      </div>
      <div class="sidebar-info-uptime">{{ t('unit.uptime') }} {{ formatUptime(now - serverStartTime) }}</div>
      <div class="sidebar-info-divider"></div>
      <div class="sidebar-info-stats">
        <div class="sidebar-info-stat">
          <div class="sidebar-info-stat-value">{{ sidebarStats.taskRunsSuccess }}</div>
          <div class="sidebar-info-stat-label" v-t="'sidebar.tasks_ok'"></div>
        </div>
        <div class="sidebar-info-stat">
          <div class="sidebar-info-stat-value">{{ sidebarStats.taskRunsFailed }}</div>
          <div class="sidebar-info-stat-label" v-t="'sidebar.tasks_fail'"></div>
        </div>
        <div class="sidebar-info-stat">
          <div class="sidebar-info-stat-value">{{ sidebarStats.totalDownloadsSuccess }}</div>
          <div class="sidebar-info-stat-label" v-t="'sidebar.downloads'"></div>
        </div>
      </div>
    </div>
    <div class="sidebar-footer">
      <div class="sidebar-lang" @click.stop>
        <div class="sidebar-btn" @click="showLangMenu = !showLangMenu"><i class="fa-solid fa-globe"></i></div>
        <div v-if="showLangMenu" class="lang-menu">
          <div v-for="loc in locales" :key="loc.code" class="lang-menu-item" :class="{ active: currentLocale === loc.code }" @click="switchLocale(loc.code)">{{ loc.label }}</div>
        </div>
      </div>
      <div class="sidebar-toggle" @click="toggleSidebar">
        <i class="fa-solid fa-angles-left"></i>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { t, setLocale, getLocale } from '../locales/index';
import { useNow } from '../composables/useNow';
import { useEventStream } from '../composables/useEventStream';

defineProps<{
  providerHasUpdate: boolean;
  coreHasUpdate: boolean;
}>();

const route = useRoute();
const now = useNow();

const showLangMenu = ref(false);
const locales = [{ code: 'zh-CN', label: '简体' }, { code: 'zh-TW', label: '繁體' }, { code: 'en-US', label: 'English' }];
const currentLocale = ref(getLocale());

function switchLocale(code: string) {
  currentLocale.value = code;
  setLocale(code);
  fetch('/api/meta', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale: code }) });
  showLangMenu.value = false;
}

interface SidebarStats { serverStartTime: number; taskRunsSuccess: number; taskRunsFailed: number; totalDownloadsSuccess: number }
const sidebarStats = ref<SidebarStats | null>(null);
const serverStartTime = ref(Date.now());

async function fetchSidebarStats() {
  try {
    const res = await fetch('/api/stats?scope=sidebar');
    const data = await res.json();
    sidebarStats.value = data;
    if (data.serverStartTime) serverStartTime.value = data.serverStartTime;
  } catch {}
}

function formatUptime(ms: number) {
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts = [];
  if (d > 0) parts.push(d + t('unit.days'));
  if (h > 0) parts.push(h + t('unit.hours'));
  if (m > 0) parts.push(m + t('unit.minutes'));
  if (s > 0 || parts.length === 0) parts.push(s + t('unit.seconds'));
  return parts.join(' ');
}

const sidebarExpanded = ref(false);
const sidebarAnimate = ref(false);

function isWideScreen() {
  return window.innerWidth > 768;
}

function toggleSidebar() {
  if (!isWideScreen()) return;
  if (!sidebarAnimate.value) sidebarAnimate.value = true;
  sidebarExpanded.value = !sidebarExpanded.value;
  localStorage.setItem('sidebar_expanded', String(sidebarExpanded.value));
}

function onResize() {
  if (!isWideScreen()) {
    sidebarExpanded.value = false;
  } else {
    sidebarExpanded.value = localStorage.getItem('sidebar_expanded') === 'true';
  }
}

const closeLangMenu = () => { showLangMenu.value = false; };

onMounted(() => {
  if (isWideScreen()) {
    sidebarExpanded.value = localStorage.getItem('sidebar_expanded') === 'true';
  } else {
    sidebarExpanded.value = false;
  }
  window.addEventListener('resize', onResize);
  document.addEventListener('click', closeLangMenu);
  fetchSidebarStats();
});
onUnmounted(() => {
  window.removeEventListener('resize', onResize);
  document.removeEventListener('click', closeLangMenu);
});

// Sidebar stats update on task completion/failure
useEventStream({
  'task:completed': fetchSidebarStats,
  'task:failed': fetchSidebarStats,
});
</script>
