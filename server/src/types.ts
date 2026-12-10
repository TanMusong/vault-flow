// Shared contract enums/shapes live in @vault-flow/provider-api — imported and
// re-exported here (never duplicated by hand) so server code and providers
// stay in lockstep.
import { TaskState, DownloadStatus, MediaType, FileStatus } from '@vault-flow/provider-api';
import type { DownloadFile, DownloadData, ExecuteTaskResult } from '@vault-flow/provider-api';

export { TaskState, DownloadStatus, MediaType, FileStatus };
export type { DownloadFile, DownloadData, ExecuteTaskResult as TaskResult };

// ─── Server-only enums ───

export enum RunState {
  Idle = 0,
  Running = 1,
  Waiting = 2,
}

export enum LogLevel {
  Info = 'info',
  Warn = 'warn',
  Error = 'error',
}

// ─── Task (display-only, managed by server) ───

export interface Task {
  id: string;
  name: string;
  site: string;
  paused: boolean;
  interval: number;
  config: Record<string, unknown>;
  next_run: string | null;
  last_state: TaskState;
  run_state: RunState;
  totalSize: number;
  downloadCount?: number;
}

// ─── Download record (server-side DB row shape) ───

export interface DownloadRecord {
  id: number;
  post_id: string;
  author: string;
  author_id: string;
  desc: string;
  state: DownloadStatus;
  state_message: string;
  files: DownloadFile[];
  data_json: Record<string, unknown>;
  created_at: string;
}

// ─── Site / Provider Info ───

export interface SiteMeta {
  label: string;
  icon: string;
  color: string;
  enabled?: boolean;
}

export interface SiteInfo {
  id: string;
  name: string | Record<string, string>;
  description: string | Record<string, string>;
  site: string | Record<string, string>;
  version: string;
  icon: string;
  enabled: boolean;
}

export interface GlobalConfig {
  port: number;
  downloadDir: string;
  dbPath: string;
  maxConcurrent: number;
  maxRunningTasks: number;
}
