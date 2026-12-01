import { ref } from 'vue';
import { t } from '../locales/index';

export type QrState = 'idle' | 'loading' | 'visible' | 'scanned';

/**
 * Shared QR login session used by the create-task modal and the task login
 * dialog. The caller owns the session task id policy (pre-generated id for new
 * tasks, existing task id for re-login); this composable owns the SSE wiring
 * and the server session lifecycle.
 */
export function useQrcodeLogin(opts: {
  getSite: () => string | null;
  getTaskId: () => string | null;
  onTaskId: (taskId: string) => void;
  /** Called on scan success with the cookie string captured by the provider. */
  onSuccess: (cookies: string) => void;
}) {
  const qrState = ref<QrState>('idle');
  const qrImage = ref('');
  const qrError = ref('');
  let qrEvents: EventSource | null = null;

  function stopQrEvents() {
    qrEvents?.close();
    qrEvents = null;
  }

  function listenQrEvents(taskId: string) {
    stopQrEvents();
    qrEvents = new EventSource(`/api/events?taskId=${taskId}`);
    qrEvents.addEventListener('qrcode:update', (e: MessageEvent) => {
      const data = JSON.parse(e.data);
      if (data.taskId !== taskId) return;
      qrImage.value = data.image;
      qrState.value = 'visible';
    });
    qrEvents.addEventListener('qrcode:scan', (e: MessageEvent) => {
      const data = JSON.parse(e.data);
      if (data.taskId !== taskId) return;
      if (data.status === 'scanned') {
        qrState.value = 'scanned';
      } else if (data.status === 'succeeded') {
        qrState.value = 'idle';
        stopQrEvents();
        opts.onSuccess(data.cookies || '');
      } else if (data.status === 'failed') {
        qrError.value = data.message || t('qrcode.failed');
        qrState.value = 'idle';
        stopQrEvents();
      }
    });
  }

  async function startQr(config: Record<string, unknown> = {}) {
    const site = opts.getSite();
    if (!site) return;
    qrError.value = '';
    qrState.value = 'loading';
    try {
      const res = await fetch('/api/tasks/qrcode/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site, taskId: opts.getTaskId() || undefined, config }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'QR start failed');
      opts.onTaskId(data.taskId);
      qrImage.value = data.image;
      qrState.value = 'visible';
      listenQrEvents(data.taskId);
    } catch (e) {
      qrState.value = 'idle';
      qrError.value = (e as Error).message;
      await cancelQr(false);
    }
  }

  async function cancelQr(backToInput: boolean) {
    const site = opts.getSite();
    const taskId = opts.getTaskId();
    stopQrEvents();
    if (backToInput) qrState.value = 'idle';
    // Always notify: the server drops the session's browser state only when
    // the task was never created, so a created task keeps its login.
    if (site && taskId) {
      try {
        await fetch('/api/tasks/qrcode/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ site, taskId }),
        });
      } catch { /* ignore */ }
    }
  }

  return { qrState, qrImage, qrError, startQr, cancelQr };
}

/** A manifest config item that carries login cookies (never task config). */
export function isCookiesItem(item: { key: string; type: string }): boolean {
  return item.type === 'cookies' || item.key === 'cookies';
}
