import * as duck from './duck';
import { reportWriteFailure } from './corruption';

// ─── Logs ───────────────────────────────────────────────────────────

export function addLog(taskId: string, level: string, message: string): void {
	void duck
		.write(() =>
			duck.logs.run(
				`INSERT INTO logs (id, level, task_id, message) VALUES (nextval('logs_id_seq'), ?, ?, ?)`,
				[level, taskId, message]
			)
		)
		.catch((err) => reportWriteFailure('addLog', err));
}

export function addSystemLog(level: string, message: string): void {
	addLog('', level, message);
}

export async function getLogs(taskId: string, limit = 100, offset = 0): Promise<{ total: number; items: Array<{ id: number; level: string; time: string; message: string }> }> {
	const total = await duck.logs.count('SELECT count(*) AS c FROM logs WHERE task_id = ?', [taskId]);
	const items = await duck.logs.all<{ id: number; level: string; time: string; message: string }>(
		'SELECT * FROM logs WHERE task_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', [taskId, limit, offset]
	);
	return { total, items };
}

export async function getAllLogs(limit = 50, offset = 0, level?: string): Promise<{ total: number; items: Array<{ id: number; level: string; time: string; message: string; taskName: string }> }> {
	const whereClause = level ? ' WHERE level = ?' : '';
	const countSql = 'SELECT count(*) AS c FROM logs' + whereClause;
	const querySql = `SELECT id, level, time, task_id, message FROM logs${whereClause} ORDER BY id DESC LIMIT ? OFFSET ?`;

	const total = level ? await duck.logs.count(countSql, [level]) : await duck.logs.count(countSql);
	const rows = level
		? await duck.logs.all<{ id: number; level: string; time: string; task_id: string; message: string }>(querySql, [level, limit, offset])
		: await duck.logs.all<{ id: number; level: string; time: string; task_id: string; message: string }>(querySql, [limit, offset]);
	// Cross-file join: task names live in core.duckdb — map them in JS.
	const taskRows = await duck.core.all<{ id: string; name: string }>('SELECT id, name FROM tasks');
	const names = new Map(taskRows.map((t) => [t.id, t.name]));
	return {
		total,
		items: rows.map((r) => ({
			id: r.id,
			level: r.level,
			time: r.time,
			message: r.message,
			taskName: r.task_id ? names.get(r.task_id) || r.task_id : '',
		})),
	};
}

export async function clearLogs(): Promise<void> {
	await duck.write(() => duck.logs.run('DELETE FROM logs'));
}
