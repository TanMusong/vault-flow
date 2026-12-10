import { ref } from 'vue';
import { useRouter } from 'vue-router';

/**
 * Provider zip upload: XHR (for upload progress), then force a ProvidersView
 * remount via a unique query so the list reflects the install.
 */
export function useProviderInstall() {
  const router = useRouter();
  const uploading = ref(false);
  const error = ref('');

  function triggerInstall() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip';
    input.onchange = async (e: Event) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      await install(file);
    };
    input.click();
  }

  async function install(file: File) {
    uploading.value = true;
    error.value = '';

    const formData = new FormData();
    formData.append('file', file);

    try {
      const xhr = new XMLHttpRequest();

      await new Promise<void>((resolve, reject) => {
        xhr.onload = () => {
          try {
            const data = JSON.parse(xhr.responseText);
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve();
            } else {
              reject(new Error(data.message || 'Installation failed'));
            }
          } catch (_e) {
            reject(new Error('Invalid response from server'));
          }
        };
        xhr.onerror = () => reject(new Error('Network error'));
        xhr.open('POST', '/api/providers/install');
        xhr.send(formData);
      });

      // Refresh providers list by reloading the page component
      // Force remount of ProvidersView via unique query (router-view keyed by fullPath)
      router.replace({ path: '/providers', query: { _t: Date.now().toString() } });
    } catch (e) {
      error.value = (e as Error).message;
      setTimeout(() => { error.value = ''; }, 5000);
    } finally {
      uploading.value = false;
    }
  }

  return { uploading, error, triggerInstall };
}
