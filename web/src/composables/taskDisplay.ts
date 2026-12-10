import { t } from '../locales/index';

/** Loose task shape shared by the task list views. */
export interface TaskLike {
  run_state?: number;
  paused?: boolean;
  last_state?: number;
  next_run?: string | null;
  _progress?: string;
}

export function isTaskDownloading(task: TaskLike | null | undefined): boolean {
  return !!task && task.run_state === 1 && !task.paused;
}

export function progressPercent(task: TaskLike): string {
  if (!task._progress) return '0%';
  const [done, total] = task._progress.split('/').map(Number);
  if (!total) return '0%';
  return Math.min(100, Math.round((done / total) * 100)) + '%';
}

export function formatInterval(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts: string[] = [];
  if (d > 0) parts.push(d + t('unit.days'));
  if (h > 0) parts.push(h + t('unit.hours'));
  if (m > 0) parts.push(m + t('unit.minutes'));
  return parts.join(' ') || '0' + t('unit.minutes');
}

export function formatCountdown(ms: number): string {
  if (ms <= 0) return t('status.downloading');
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return h + 'h ' + m + 'm';
  if (m > 0) return m + 'm ' + s + 's';
  return s + 's';
}

export function taskCountdownText(task: TaskLike, now: number): string {
  if (isTaskDownloading(task) || task.paused || task.last_state === 2) return '';
  if (!task.next_run) return '';
  const diff = new Date(task.next_run).getTime() - now;
  if (diff <= 0) return t('status.downloading');
  return formatCountdown(diff);
}

export function formatSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB';
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return bytes + ' B';
}

/**
 * Seed `_progress` (the display string) from the API's server-authoritative
 * `progress` field after a fetch — restores bars after a page refresh.
 */
export function applyApiProgress(tasks: TaskLike[]): void {
  for (const task of tasks) {
    const p = (task as { progress?: { processed: number; total: number } | null }).progress;
    if (p) task._progress = `${p.processed}/${p.total}`;
  }
}

/** Apply a `task:progress` SSE payload to the matching task. */
export function applyProgressEvent(tasks: TaskLike[], data: { taskId: string; processed: number; total: number }): void {
  const task = tasks.find((t) => (t as { id?: string }).id === data.taskId);
  if (task) task._progress = `${data.processed}/${data.total}`;
}

/** Icon for a download row — derived from its media mix. */
export function downloadIcon(d: { files?: { type?: string }[] }): string {
  if (!d.files || d.files.length === 0) return 'fa-solid fa-file';
  const hasVideo = d.files.some((f) => f.type === 'video');
  const hasImage = d.files.some((f) => f.type === 'image');
  if (hasVideo && hasImage) return 'fa-solid fa-layer-group';
  if (hasVideo) return 'fa-solid fa-video';
  return 'fa-solid fa-image';
}

/** Short "N photos · M videos" summary for a download row. */
export function resourceText(d: { files?: { type?: string }[] }): string {
  if (!d.files) return '-';
  let photos = 0, videos = 0;
  d.files.forEach((f) => { if (f.type === 'image') photos++; else if (f.type === 'video') videos++; });
  const parts: string[] = [];
  if (photos > 0) parts.push(photos + ' ' + t(photos === 1 ? 'count.photo' : 'count.photos'));
  if (videos > 0) parts.push(videos + ' ' + t(videos === 1 ? 'count.video' : 'count.videos'));
  return parts.join(' · ') || '-';
}

/** Localized timestamp — API times are UTC without the Z suffix. */
export function formatTime(timeStr: string): string {
  if (!timeStr) return '';
  return new Date(timeStr + 'Z').toLocaleString();
}
