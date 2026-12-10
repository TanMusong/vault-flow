import * as duck from './duck';
import { reportWriteFailure } from './corruption';

// ─── Stats ──────────────────────────────────────────────────────────

/** Shared by the download domain: a successful download moves the counters. */
export async function applyStats(completedDelta: number, sizeDelta: number, taskId?: string): Promise<void> {
	await duck.core.run(
		`UPDATE stats SET completed_count = completed_count + ?, total_size = greatest(0, total_size + ?), updated_at = strftime(now(), '%Y-%m-%d %H:%M:%S') WHERE id = 1`,
		[completedDelta, sizeDelta]
	);
	if (taskId !== undefined) {
		await duck.core.run(
			`UPDATE tasks SET total_size = greatest(0, total_size + ?) WHERE id = ?`,
			[sizeDelta, taskId]
		);
	}
}

export async function getAllTaskStats(): Promise<{ totalCompleted: number; totalSize: number; taskRunsSuccess: number; taskRunsFailed: number }> {
	const row = await duck.core.get<Record<string, number>>(
		'SELECT completed_count, total_size, task_runs_success, task_runs_failed FROM stats WHERE id = 1'
	);
	return {
		totalCompleted: row?.completed_count || 0,
		totalSize: row?.total_size || 0,
		taskRunsSuccess: row?.task_runs_success || 0,
		taskRunsFailed: row?.task_runs_failed || 0,
	};
}

export function updateStats(completedDelta: number, sizeDelta: number): void {
	void duck.write(() => applyStats(completedDelta, sizeDelta)).catch((err) => reportWriteFailure('updateStats', err));
}

export function updateTaskRunStats(success: boolean): void {
	const field = success ? 'task_runs_success' : 'task_runs_failed';
	void duck
		.write(() =>
			duck.core.run(`UPDATE stats SET ${field} = ${field} + 1, updated_at = strftime(now(), '%Y-%m-%d %H:%M:%S') WHERE id = 1`)
		)
		.catch((err) => reportWriteFailure('updateTaskRunStats', err));
}
