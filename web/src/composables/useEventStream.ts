import { onUnmounted } from 'vue';

export type StreamHandlers = Record<string, (data: any) => void>;

/**
 * Shared SSE connection with auto-reconnect. Call sites only declare their
 * event handlers — the EventSource lifecycle lives here.
 */
export function useEventStream(handlers: StreamHandlers): () => void {
  let eventSource: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (eventSource) eventSource.close();
    eventSource = new EventSource('/api/events');
    for (const [name, fn] of Object.entries(handlers)) {
      eventSource.addEventListener(name, (e) => {
        try {
          fn(JSON.parse((e as MessageEvent).data));
        } catch { /* malformed payload must not kill the stream */ }
      });
    }
    eventSource.onerror = () => {
      eventSource?.close();
      reconnectTimer = setTimeout(connect, 3000);
    };
  };

  connect();

  const cleanup = () => {
    eventSource?.close();
    eventSource = null;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };
  onUnmounted(cleanup);
  return cleanup;
}
