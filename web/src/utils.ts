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

/**
 * Preview URL for a downloaded media file. Path segments must be encoded:
 * filenames can contain `#` (douyin hashtags) or `%`, which an unencoded URL
 * would parse as fragment/escape and never reach the server.
 */
export function previewUrl(taskId: string, postId: string, filename: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/preview/${encodeURIComponent(postId)}/${encodeURIComponent(filename)}`;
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
