import { ref, onMounted, onUnmounted } from 'vue';
import type { BootstrapStatus } from '../utils';

/**
 * Boot-screen orchestration: poll /api/bootstrap/status until the server is
 * ready, hold on the first-run setup wizard, and surface the missing-browser
 * overlay. `onReady` fires exactly once, when the app becomes usable.
 */
export function useBootstrap(onReady: () => void) {
  const bootstrapStatus = ref<BootstrapStatus | null>(null);
  const bootstrapReady = ref(false);
  const setupRequired = ref(false);
  const environmentMissing = ref(false);
  let bootstrapTimer: ReturnType<typeof setTimeout> | null = null;
  let readyFired = false;

  async function pollBootstrapStatus() {
    try {
      const res = await fetch('/api/bootstrap/status');
      if (res.ok) {
        const data = await res.json() as BootstrapStatus;
        bootstrapStatus.value = data;
        if (data.setupRequired) {
          // First-run wizard: stop polling until the user submits the paths.
          setupRequired.value = true;
          return;
        }
        if (data.ready) {
          bootstrapReady.value = true;
          if (!readyFired) {
            readyFired = true;
            checkEnvironment();
            onReady();
          }
          return;
        }
      }
    } catch { /* server not accepting connections yet */ }
    bootstrapTimer = setTimeout(pollBootstrapStatus, 700);
  }

  function onSetupSubmitted() {
    // Paths are saved on the server; resume boot progress polling.
    setupRequired.value = false;
    pollBootstrapStatus();
  }

  // Browser component check: when Playwright Chromium is missing (desktop
  // first run), block the UI with the download overlay (AGENTS.md §6).
  function checkEnvironment() {
    fetch('/api/environment/status')
      .then(r => r.json())
      .then((data: { ready?: boolean }) => { if (data.ready === false) environmentMissing.value = true; })
      .catch(() => {});
  }

  onMounted(() => {
    pollBootstrapStatus();
  });
  onUnmounted(() => {
    if (bootstrapTimer) { clearTimeout(bootstrapTimer); bootstrapTimer = null; }
  });

  return {
    bootstrapStatus,
    bootstrapReady,
    setupRequired,
    environmentMissing,
    onSetupSubmitted,
    checkEnvironment,
  };
}
