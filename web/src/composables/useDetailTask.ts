import { ref, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useEventStream } from './useEventStream';

/**
 * The task behind the detail page's top-bar actions (run / pause / login).
 * The view owns its own copy of the fetched task; this state only feeds the
 * chrome, and refreshes on task lifecycle events while the detail route is up.
 */
export function useDetailTask() {
  const route = useRoute();
  const detailTask = ref<any>(null);
  const showLoginDialog = ref(false);

  const isDetailDownloading = computed(() => {
    if (!detailTask.value || detailTask.value.paused) return false;
    return detailTask.value.run_state === 1;
  });

  async function fetchDetailTask(id: string) {
    try {
      const res = await fetch(`/api/tasks/${id}`);
      if (res.ok) detailTask.value = await res.json();
    } catch {}
  }

  async function runDetailTask() {
    if (!detailTask.value) return;
    await fetch(`/api/tasks/${detailTask.value.id}/run`, { method: 'POST' });
    await fetchDetailTask(detailTask.value.id);
  }

  async function toggleDetailPause() {
    if (!detailTask.value) return;
    try {
      const res = await fetch(`/api/tasks/${detailTask.value.id}/pause`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        detailTask.value.paused = data.paused;
      }
    } catch {}
  }

  function onLoggedIn(task: any) {
    if (task) detailTask.value = task;
  }

  const refreshIfDetail = () => {
    if (route.name === 'detail' && detailTask.value) fetchDetailTask(detailTask.value.id);
  };

  watch(() => route.params.id, (id) => {
    if (route.name === 'detail' && id) {
      fetchDetailTask(id as string);
    } else {
      detailTask.value = null;
    }
  }, { immediate: true });

  useEventStream({
    'task:completed': refreshIfDetail,
    'task:failed': refreshIfDetail,
    'task:started': refreshIfDetail,
    'task:paused': refreshIfDetail,
    'scheduler:updated': refreshIfDetail,
  });

  return {
    detailTask,
    showLoginDialog,
    isDetailDownloading,
    fetchDetailTask,
    runDetailTask,
    toggleDetailPause,
    onLoggedIn,
  };
}
