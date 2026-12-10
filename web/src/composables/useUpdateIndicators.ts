import { ref } from 'vue';
import { useEventStream } from './useEventStream';

/**
 * The sidebar's update dots: core version update plus any provider update.
 * Owns both the initial checks and the later invalidations.
 */
export function useUpdateIndicators() {
  const coreHasUpdate = ref(false);
  const providerHasUpdate = ref(false);

  function refreshProviderUpdate() {
    fetch('/api/providers').then(r => r.json()).then(data => {
      providerHasUpdate.value = data.some((p: { update?: unknown }) => p.update);
    }).catch(() => {});
  }

  // Registered at setup time — useEventStream's cleanup hook needs the
  // component instance, so it must not live inside checkAll's async callback.
  useEventStream({
    'provider:update-available': () => { providerHasUpdate.value = true; },
  });

  function checkAll() {
    fetch('/api/meta').then(r => r.json()).then(data => {
      if (data.update?.hasUpdate) coreHasUpdate.value = true;
    }).catch(() => {});
    refreshProviderUpdate();
    // Re-check provider updates when providers page completes an update
    window.addEventListener('providers-updated', refreshProviderUpdate);
  }

  return { coreHasUpdate, providerHasUpdate, checkAll };
}
