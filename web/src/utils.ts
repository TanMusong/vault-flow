/**
 * Return the URL if it uses a safe scheme (http/https), otherwise '#'.
 * Prevents `javascript:` and other dangerous schemes from being bound to href.
 */
export function safeUrl(url: unknown): string {
  if (typeof url !== 'string' || !url) return '#';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return url;
  } catch {
    // relative URLs are fine
    if (!/^\s*(javascript|data|vbscript):/i.test(url)) return url;
  }
  return '#';
}

/** Shape of GET /api/bootstrap/status — server startup progress. */
export interface BootstrapStatus {
  ready: boolean;
  current: string | null;
  steps: { id: string; done: boolean }[];
  error: string | null;
  /** First-run path setup has not been completed yet */
  setupRequired: boolean;
}
