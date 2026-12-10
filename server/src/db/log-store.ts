import * as duck from './duck';
import { reportWriteFailure } from './corruption';

// ─── Logs ───────────────────────────────────────────────────────────

export function addLog(taskId: string, level: string, message: string): void {
	void duck
		.write(() =>
			duck.run(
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
	const total = await duck.count('SELECT count(*) AS c FROM logs WHERE task_id = ?', [taskId]);
	const items = await duck.all<{ id: number; level: string; time: string; message: string }>(
		'SELECT * FROM logs WHERE task_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', [taskId, limit, offset]
	);
	return { total, items };
}

export async function getAllLogs(limit = 50, offset = 0, level?: string): Promise<{ total: number; items: Array<{ id: number; level: string; time: string; message: string; taskName: string }> }> {
	const whereClause = level ? ' WHERE l.level = ?' : '';
	const countSql = 'SELECT count(*) AS c FROM logs l' + whereClause;
	const querySql = `SELECT l.id, l.level, l.time, l.message, CASE WHEN l.task_id = '' THEN '' ELSE COALESCE(t.name, l.task_id) END AS taskName FROM logs l LEFT JOIN tasks t ON l.task_id = t.id${whereClause} ORDER BY l.id DESC LIMIT ? OFFSET ?`;

	const total = level ? await duck.count(countSql, [level]) : await duck.count(countSql);
	const rows = level
		? await duck.all<{ id: number; level: string; time: string; message: string; taskName: string | null }>(querySql, [level, limit, offset])
		: await duck.all<{ id: number; level: string; time: string; message: string; taskName: string | null }>(querySql, [limit, offset]);
	return { total, items: rows.map((r) => ({ ...r, taskName: r.taskName || '' })) };
}

export async function clearLogs(): Promise<void> {
	await duck.write(() => duck.run('DELETE FROM logs'));
}
