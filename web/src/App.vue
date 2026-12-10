<template>
  <BootstrapScreen v-if="!bootstrapReady && !setupRequired" :status="bootstrapStatus" />
  <SetupWizard v-else-if="!bootstrapReady" @submitted="onSetupSubmitted" />
  <div v-else class="layout">
    <EnvironmentOverlay v-if="environmentMissing" @ready="environmentMissing = false" />
    <AppSidebar :provider-has-update="providerHasUpdate" :core-has-update="coreHasUpdate" />
    <main class="main-content">
      <AppTopBar @new-task="handleNewTask" @add-provider="triggerInstall" />
      <div class="page-container">
        <router-view :key="route.fullPath" />
      </div>
    </main>
    <CreateTaskModal :visible="showCreateModal" @close="showCreateModal = false" @created="showCreateModal = false" />
    <ProviderInstallOverlay
      :uploading="uploading"
      :error="installError"
      :no-providers-visible="noProvidersVisible"
      :no-providers-message="noProvidersMessage"
      @dismiss-error="installError = ''"
      @dismiss-no-providers="noProvidersVisible = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { t, getLocale } from './locales/index';
import CreateTaskModal from './components/CreateTaskModal.vue';
import BootstrapScreen from './components/BootstrapScreen.vue';
import SetupWizard from './components/SetupWizard.vue';
import EnvironmentOverlay from './components/EnvironmentOverlay.vue';
import AppSidebar from './components/AppSidebar.vue';
import AppTopBar from './components/AppTopBar.vue';
import ProviderInstallOverlay from './components/ProviderInstallOverlay.vue';
import { useBootstrap } from './composables/useBootstrap';
import { useUpdateIndicators } from './composables/useUpdateIndicators';
import { useProviderInstall } from './composables/useProviderInstall';

const route = useRoute();
const showCreateModal = ref(false);

const { coreHasUpdate, providerHasUpdate, checkAll: checkUpdates } = useUpdateIndicators();
const { uploading, error: installError, triggerInstall } = useProviderInstall();

const {
  bootstrapStatus,
  bootstrapReady,
  setupRequired,
  environmentMissing,
  onSetupSubmitted,
} = useBootstrap(() => {
  // Tell the server which locale the UI speaks, then check for updates.
  fetch('/api/meta', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale: getLocale() }) });
  checkUpdates();
});

const noProvidersMessage = ref('');
const noProvidersVisible = ref(false);

async function handleNewTask() {
  try {
    const res = await fetch('/api/providers');
    const data = await res.json();
    const installed = data.filter((p: any) => p.installed);
    if (!installed || installed.length === 0) {
      noProvidersMessage.value = t('modal.no_installed_providers');
      noProvidersVisible.value = true;
      setTimeout(() => { noProvidersVisible.value = false; }, 5000);
      return;
    }
    showCreateModal.value = true;
  } catch (_e) {
    showCreateModal.value = true;
  }
}

watch(() => route.fullPath, () => {
  const el = document.querySelector('.page-container');
  if (el) el.scrollTop = 0;
});
</script>

<style>
* { margin: 0; padding: 0; box-sizing: border-box; }

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: #0b0d10;
  color: #e0e0e0;
  overflow: hidden;
  height: 100vh;
  height: 100dvh;
}

.layout {
  display: flex;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
}

.sidebar {
  width: 64px;
  background: #0f1215;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  z-index: 100;
}
.sidebar.expanded { width: 220px; }
.sidebar.animate { transition: width 0.2s ease; }

.sidebar-logo {
  height: 60px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  font-size: 20px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
}
.sidebar-logo-icon { width: 28px; height: 28px; flex-shrink: 0; margin-right: 10px; transition: margin 0.2s; }
.sidebar.expanded .sidebar-logo-icon { margin-right: 10px; }
.sidebar:not(.expanded) .sidebar-logo-icon { margin-right: 0; }
.sidebar-logo-text { font-size: 18px; font-weight: 700; transition: opacity 0.2s, width 0.2s; overflow: hidden; }
.sidebar.expanded .sidebar-logo-text { opacity: 1; width: auto; }
.sidebar:not(.expanded) .sidebar-logo-text { opacity: 0; width: 0; }

.sidebar-nav {
  flex: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 8px;
}

.sidebar-nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
  color: #95989e;
  font-size: 14px;
  transition: all 0.15s;
  white-space: nowrap;
  overflow: hidden;
  text-decoration: none;
}
.sidebar-nav-item i { width: 20px; text-align: center; font-size: 16px; flex-shrink: 0; }
.sidebar-nav-item span { transition: opacity 0.2s; }
.sidebar-nav-item:hover { background: rgba(255,255,255,0.05); }
.sidebar-nav-item.active { background: #0f2f74; color: #fff; }
.sidebar-nav-text { position: relative; }
.sidebar-nav-item.has-update .sidebar-nav-text::after {
  content: '';
  position: absolute;
  top: -3px;
  right: -8px;
  width: 8px;
  height: 8px;
  background: #f44336;
  border-radius: 50%;
}

.sidebar-spacer { flex: 1; }

.sidebar-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0;
  border-top: 1px solid #1e2226;
}
.sidebar-btn {
  padding: 6px 8px;
  color: #95989e;
  cursor: pointer;
  border-radius: 6px;
  transition: color 0.15s;
  font-size: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.sidebar-btn:hover { color: #fff; }
.sidebar-lang { position: relative; }
.lang-menu {
  position: absolute;
  bottom: 100%;
  left: 0;
  background: #1a1d21;
  border: 1px solid #2a2d31;
  border-radius: 8px;
  padding: 4px;
  min-width: 90px;
  z-index: 200;
  margin-bottom: 6px;
  box-shadow: 0 -4px 12px rgba(0,0,0,0.3);
}
.lang-menu-item {
  padding: 6px 12px;
  font-size: 13px;
  color: #95989e;
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.15s;
}
.lang-menu-item:hover { color: #fff; background: rgba(255,255,255,0.05); }
.lang-menu-item.active { color: #fff; background: #0f2f74; }

.sidebar-toggle {
  padding: 6px 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: #95989e;
  transition: color 0.15s;
  border-radius: 6px;
}
.sidebar-toggle:hover { color: #fff; }
.sidebar.expanded .sidebar-toggle i { transform: rotate(0deg); }
.sidebar:not(.expanded) .sidebar-toggle i { transform: rotate(180deg); }

.sidebar-info {
  margin: 0 8px 8px;
  background: #14171b;
  border-radius: 10px;
  padding: 12px;
  color: #e0e0e0;
}
.sidebar-info-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
}
.sidebar-info-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #4caf50;
  animation: pulse 2s infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
.sidebar-info-uptime {
  font-size: 11px;
  color: #95989e;
  margin-top: 2px;
}
.sidebar-info-divider {
  height: 1px;
  background: #1e2226;
  margin: 10px 0;
}
.sidebar-info-stats {
  display: flex;
  gap: 0;
}
.sidebar-info-stat {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.sidebar-info-stat-value { color: #fff; font-weight: 700; font-size: 16px; }
.sidebar-info-stat-label { color: #95989e; font-size: 10px; }

.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.top-bar {
  padding: 16px 24px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
}
.top-bar-left { display: flex; align-items: center; gap: 12px; }
.btn-back { background: none; border: none; color: #95989e; font-size: 18px; cursor: pointer; padding: 4px 8px; border-radius: 6px; transition: all 0.15s; }
.btn-back:hover { color: #fff; background: rgba(255,255,255,0.05); }
.top-bar-title { font-size: 18px; font-weight: 600; color: #fff; margin-bottom: 2px; }
.top-bar-desc { font-size: 12px; color: #95989e; }

.btn { padding: 8px 16px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 500; transition: all 0.15s; display: inline-flex; align-items: center; gap: 6px; text-decoration: none; }
.btn:hover { filter: brightness(1.15); }
.btn-primary { background: #0f2f74; color: #fff; }
.btn-primary:disabled { background: #333; color: #666; cursor: not-allowed; }
.btn-ghost { background: transparent; color: #888; border: 1px solid #333; }
.btn-ghost:hover { color: #fff; border-color: #555; }
.btn-sm { padding: 6px 12px; font-size: 12px; }
.btn-danger { background: #f44336; color: #fff; }
.btn-danger:hover { filter: brightness(1.15); }
.btn-gray { background: #333; color: #fff; }
.btn-gray:hover { filter: brightness(1.15); }

.detail-top-actions { display: flex; gap: 8px; }

.page-container {
  flex: 1;
  overflow-y: auto;
  padding: 0 24px 24px;
}

@media (max-width: 768px) {
  .sidebar-footer .sidebar-toggle { display: none; }
  .sidebar-footer { justify-content: center; }
}

/* Provider install overlay */
.provider-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.provider-dialog {
  background: #1a1d21;
  border-radius: 12px;
  padding: 24px;
  min-width: 300px;
  text-align: center;
}
.provider-title {
  color: #fff;
  font-size: 15px;
  font-weight: 500;
  margin-bottom: 16px;
}
.provider-progress-bar {
  height: 4px;
  background: #2a2d31;
  border-radius: 2px;
  overflow: hidden;
}
.provider-progress-bar.indeterminate .provider-progress-fill {
  width: 40%;
  animation: indeterminate 1.5s ease-in-out infinite;
}
.provider-progress-fill {
  height: 100%;
  background: #3175f0;
  border-radius: 2px;
}
@keyframes indeterminate {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(350%); }
}
.provider-progress-text {
  color: #95989e;
  font-size: 13px;
}
.provider-error-toast {
  position: fixed;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  background: #7a2020;
  color: #fff;
  padding: 12px 20px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
  z-index: 1001;
}
.no-providers-toast {
  position: fixed;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  background: #2a5a2a;
  color: #fff;
  padding: 12px 20px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
  z-index: 1001;
}
</style>
