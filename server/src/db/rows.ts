import type { Task, DownloadFile } from '../types';

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
	if (typeof raw !== 'string' || !raw) return fallback;
	try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export interface DbRow {
	id: string;
	name: string;
	site: string;
	paused: number;
	interval: number;
	config: string;
	next_run: string | null;
	last_state: number;
	run_state: number;
	total_size: number;
}

export function mapRowToTask(row: DbRow, downloadCount?: number): Task {
	return {
		id: row.id,
		name: row.name,
		site: row.site,
		paused: !!row.paused,
		interval: row.interval,
		config: safeJsonParse(row.config, {}),
		next_run: row.next_run,
		last_state: row.last_state,
		run_state: row.run_state || 0,
		downloadCount,
		totalSize: row.total_size || 0
	};
}

export function mapUnifiedRow(r: Record<string, unknown>, taskMap: Map<string, { name: string; site: string }>): import('../types').DownloadRecord & { taskId: string; taskName: string; taskSite: string } {
	const taskId = r.task_id as string;
	const task = taskMap.get(taskId);
	return {
		id: r.id as number,
		post_id: r.post_id as string,
		author: r.author as string,
		author_id: r.author_id as string,
		desc: r.desc as string,
		state: r.state as number,
		state_message: r.state_message as string,
		files: safeJsonParse<DownloadFile[]>(r.files_json, []),
		data_json: safeJsonParse(r.data_json, {}),
		created_at: r.created_at as string,
		taskId,
		taskName: task?.name || '',
		taskSite: task?.site || '',
	};
}
