import * as duck from './duck';
import { mapRowToTask, type DbRow } from './rows';
import { dropTaskIndex } from './post-index';
import type { Task } from '../types';

// ─── Tasks ──────────────────────────────────────────────────────────

export async function getTasks(): Promise<Task[]> {
	const rows = await duck.core.all<DbRow>('SELECT * FROM tasks ORDER BY next_run DESC');
	const counts = await duck.downloads.all<{ task_id: string; c: number }>(
		'SELECT task_id, count(*) AS c FROM downloads GROUP BY task_id'
	);
	const countMap = new Map(counts.map((r) => [r.task_id, r.c]));
	return rows.map((row) => mapRowToTask(row, countMap.get(row.id) ?? 0));
}

export async function getTask(id: string): Promise<Task | null> {
	const row = await duck.core.get<DbRow>('SELECT * FROM tasks WHERE id = ?', [id]);
	if (!row) return null;
	const countRow = await duck.downloads.get<{ c: number }>('SELECT count(*) AS c FROM downloads WHERE task_id = ?', [id]);
	return mapRowToTask(row, countRow?.c ?? 0);
}

export function generateTaskId(): string {
	return crypto.randomUUID();
}

export async function addTask(data: { id?: string; name: string; site: string; interval?: number; config?: Record<string, unknown> }): Promise<Task> {
	const id = data.id || crypto.randomUUID();
	const configJson = JSON.stringify(data.config || {});
	await duck.core.run(
		'INSERT INTO tasks (id, name, site, "interval", config) VALUES (?, ?, ?, ?, ?)',
		[id, data.name || 'Unnamed', data.site, data.interval || 1800, configJson]
	);
	return (await getTask(id))!;
}

export async function updateTask(id: string, data: Partial<{ name: string; interval: number; paused: boolean; config: Record<string, unknown> }>): Promise<Task | null> {
	const fields: string[] = [];
	const values: duck.SqlParam[] = [];
	if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
	if (data.interval !== undefined) { fields.push('"interval" = ?'); values.push(data.interval); }
	if (data.paused !== undefined) { fields.push('paused = ?'); values.push(data.paused ? 1 : 0); }
	if (data.config !== undefined) { fields.push('config = ?'); values.push(JSON.stringify(data.config)); }
	if (fields.length === 0) return getTask(id);
	values.push(id);
	await duck.core.run(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`, values);
	return getTask(id);
}

export async function setTaskRunState(id: string, state: { last_state?: number; nextRun?: string | null; run_state?: number }): Promise<void> {
	const fields: string[] = [];
	const values: duck.SqlParam[] = [];
	if (state.last_state !== undefined) { fields.push('last_state = ?'); values.push(state.last_state); }
	if ('nextRun' in state) { fields.push('next_run = ?'); values.push(state.nextRun); }
	if (state.run_state !== undefined) { fields.push('run_state = ?'); values.push(state.run_state); }
	if (fields.length === 0) return;
	values.push(id);
	await duck.write(() => duck.core.run(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`, values));
}

export async function deleteTask(id: string): Promise<void> {
	await duck.write(async () => {
		await duck.downloads.run('DELETE FROM downloads WHERE task_id = ?', [id]);
		await duck.core.run('DELETE FROM tasks WHERE id = ?', [id]);
	});
	dropTaskIndex(id);
}

export async function toggleTaskPause(taskId: string): Promise<boolean> {
	return duck.write(async () => {
		const task = await getTask(taskId);
		if (!task) return false;
		const newPaused = task.paused ? 0 : 1;
		await duck.core.run('UPDATE tasks SET paused = ? WHERE id = ?', [newPaused, taskId]);
		return !!newPaused;
	});
}

export async function resetStaleRunStates(): Promise<number> {
	return duck.write(() =>
		duck.core.run(`UPDATE tasks SET run_state = 0 WHERE run_state = 1`)
	);
}
