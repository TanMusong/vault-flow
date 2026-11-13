import path from 'path';
import fs from 'fs';
import * as duck from './duck';
import { migrateSqliteToDuck, restoreCountersFromLegacy } from './migrate-sqlite';
import { config } from '../config/manager';
import type { Task, DownloadData, DownloadRecord, DownloadFile } from '../types';

function ensureDir(dir: string): void {
	if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
	if (typeof raw !== 'string' || !raw) return fallback;
	try { return JSON.parse(raw) as T; } catch { return fallback; }
}

// ─── Schema ─────────────────────────────────────────────────────────
//
// `interval` and `desc` are reserved words in DuckDB, so they are always
// quoted. Timestamps stay TEXT in the `YYYY-MM-DD HH:MM:SS` shape SQLite's
// `datetime('now')` produced, so cursor pagination keeps working on import.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	site TEXT NOT NULL,
	paused INTEGER DEFAULT 0,
	"interval" INTEGER DEFAULT 1800,
	config TEXT DEFAULT '{}',
	next_run TEXT,
	last_state INTEGER DEFAULT 0,
	run_state INTEGER DEFAULT 0,
	total_size BIGINT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS downloads (
	id BIGINT,
	task_id TEXT NOT NULL,
	post_id TEXT,
	author TEXT,
	author_id TEXT,
	"desc" TEXT,
	state INTEGER DEFAULT 0,
	state_message TEXT DEFAULT '',
	files_json TEXT DEFAULT '[]',
	data_json TEXT DEFAULT '{}',
	created_at TEXT DEFAULT strftime(now(), '%Y-%m-%d %H:%M:%S')
);

CREATE INDEX IF NOT EXISTS idx_downloads_task_id ON downloads(task_id);
CREATE INDEX IF NOT EXISTS idx_downloads_state ON downloads(state);
CREATE INDEX IF NOT EXISTS idx_downloads_created_at ON downloads(created_at);

CREATE TABLE IF NOT EXISTS logs (
	id BIGINT,
	level TEXT NOT NULL DEFAULT 'error',
	time TEXT DEFAULT strftime(now(), '%Y-%m-%d %H:%M:%S'),
	task_id TEXT DEFAULT '',
	message TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stats (
	id INTEGER PRIMARY KEY,
	completed_count BIGINT DEFAULT 0,
	total_size BIGINT DEFAULT 0,
	task_runs_success BIGINT DEFAULT 0,
	task_runs_failed BIGINT DEFAULT 0,
	updated_at TEXT DEFAULT strftime(now(), '%Y-%m-%d %H:%M:%S')
);

CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT
);
`;

// ─── Sync post index ────────────────────────────────────────────────
//
// ProviderContext declares `hasPostDownloadRecord` / `hasSuccessfulDownloadRecord`
// as synchronous booleans and external providers rely on that. DuckDB has no
// synchronous query path in Node, so those two answers come from an in-memory
// index that is maintained synchronously alongside every write.

interface PostEntry {
	hasAny: boolean;
	hasSuccess: boolean;
}

const postIndex = new Map<string, Map<string, PostEntry>>();

function indexEntry(taskId: string, postId: string): PostEntry {
	let byPost = postIndex.get(taskId);
	if (!byPost) { byPost = new Map(); postIndex.set(taskId, byPost); }
	let entry = byPost.get(postId);
	if (!entry) { entry = { hasAny: false, hasSuccess: false }; byPost.set(postId, entry); }
	return entry;
}

function dropTaskIndex(taskId: string): void {
	postIndex.delete(taskId);
}

async function loadPostIndex(): Promise<void> {
	postIndex.clear();
	const rows = await duck.all<{ task_id: string; post_id: string; has_success: boolean }>(
		`SELECT task_id, post_id, bool_or(state = 1) AS has_success FROM downloads GROUP BY task_id, post_id`
	);
	for (const row of rows) {
		if (!row.post_id) continue;
		const entry = indexEntry(row.task_id, row.post_id);
		entry.hasAny = true;
		entry.hasSuccess = !!row.has_success;
	}
}

// ─── Init ───────────────────────────────────────────────────────────

async function init(): Promise<void> {
	ensureDir(config.databaseDir);
	const dbPath = path.join(config.databaseDir, 'vault-flow.duckdb');

	await duck.open(dbPath);
	await duck.exec(SCHEMA);

	// Upgrade path: fold any pre-DuckDB vault-flow.db into this database.
	// Runs before the stats seed so a migrated stats row is authoritative.
	const migration = await migrateSqliteToDuck(config.databaseDir);
	if (migration.migrated) {
		console.log(`[store] Upgraded legacy SQLite database (${migration.reason})`);
	} else if (migration.reason !== 'no legacy sqlite database' && migration.reason !== 'already migrated') {
		console.error(`[store] SQLite migration skipped: ${migration.reason}`);
	}

	await duck.exec(`INSERT INTO stats (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM stats WHERE id = 1)`);

	// Counters written before the integer binding fix may hold wrapped values.
	// Prefer restoring the pre-upgrade snapshot (the upgrade always keeps a
	// backup), and only rebuild from the download rows when there is none.
	const repaired = await duck.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', ['stats_recomputed_at']);
	if (!repaired) {
		const restored = await restoreCountersFromLegacy(config.databaseDir);
		if (!restored) await recomputeStats();
		await duck.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['stats_recomputed_at', new Date().toISOString()]);
	}

	await loadPostIndex();
}

// ─── Tasks ──────────────────────────────────────────────────────────

interface DbRow {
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

function mapRowToTask(row: DbRow, downloadCount?: number): Task {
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

async function getTasks(): Promise<Task[]> {
	const rows = await duck.all<DbRow>('SELECT * FROM tasks ORDER BY next_run DESC');
	const counts = await duck.all<{ task_id: string; c: number }>(
		'SELECT task_id, count(*) AS c FROM downloads GROUP BY task_id'
	);
	const countMap = new Map(counts.map((r) => [r.task_id, r.c]));
	return rows.map((row) => mapRowToTask(row, countMap.get(row.id) ?? 0));
}

async function getTask(id: string): Promise<Task | null> {
	const row = await duck.get<DbRow>('SELECT * FROM tasks WHERE id = ?', [id]);
	if (!row) return null;
	const countRow = await duck.get<{ c: number }>('SELECT count(*) AS c FROM downloads WHERE task_id = ?', [id]);
	return mapRowToTask(row, countRow?.c ?? 0);
}

function generateTaskId(): string {
	return crypto.randomUUID();
}

async function addTask(data: { id?: string; name: string; site: string; interval?: number; config?: Record<string, unknown> }): Promise<Task> {
	const id = data.id || crypto.randomUUID();
	const configJson = JSON.stringify(data.config || {});
	await duck.run(
		'INSERT INTO tasks (id, name, site, "interval", config) VALUES (?, ?, ?, ?, ?)',
		[id, data.name || 'Unnamed', data.site, data.interval || 1800, configJson]
	);
	return (await getTask(id))!;
}

async function updateTask(id: string, data: Partial<{ name: string; interval: number; paused: boolean; config: Record<string, unknown> }>): Promise<Task | null> {
	const fields: string[] = [];
	const values: duck.SqlParam[] = [];
	if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
	if (data.interval !== undefined) { fields.push('"interval" = ?'); values.push(data.interval); }
	if (data.paused !== undefined) { fields.push('paused = ?'); values.push(data.paused ? 1 : 0); }
	if (data.config !== undefined) { fields.push('config = ?'); values.push(JSON.stringify(data.config)); }
	if (fields.length === 0) return getTask(id);
	values.push(id);
	await duck.run(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`, values);
	return getTask(id);
}

async function setTaskRunState(id: string, state: { last_state?: number; nextRun?: string | null; run_state?: number }): Promise<void> {
	const fields: string[] = [];
	const values: duck.SqlParam[] = [];
	if (state.last_state !== undefined) { fields.push('last_state = ?'); values.push(state.last_state); }
	if ('nextRun' in state) { fields.push('next_run = ?'); values.push(state.nextRun); }
	if (state.run_state !== undefined) { fields.push('run_state = ?'); values.push(state.run_state); }
	if (fields.length === 0) return;
	values.push(id);
	await duck.write(() => duck.run(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`, values));
}

async function deleteTask(id: string): Promise<void> {
	await duck.write(async () => {
		await duck.run('DELETE FROM downloads WHERE task_id = ?', [id]);
		await duck.run('DELETE FROM tasks WHERE id = ?', [id]);
	});
	dropTaskIndex(id);
}

async function toggleTaskPause(taskId: string): Promise<boolean> {
	return duck.write(async () => {
		const task = await getTask(taskId);
		if (!task) return false;
		const newPaused = task.paused ? 0 : 1;
		await duck.run('UPDATE tasks SET paused = ? WHERE id = ?', [newPaused, taskId]);
		return !!newPaused;
	});
}

// ─── Downloads ──────────────────────────────────────────────────────

function addDownload(taskId: string, data: DownloadData): void {
	// Update the sync index before yielding so providers that call
	// hasPostDownloadRecord() straight afterwards get the right answer.
	const entry = indexEntry(taskId, data.id);
	entry.hasAny = true;
	if (data.state === 1) entry.hasSuccess = true;

	void duck
		.write(async () => {
			await duck.run(
				`INSERT INTO downloads (id, task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at)
				 SELECT coalesce(max(id), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime(now(), '%Y-%m-%d %H:%M:%S')
				 FROM downloads`,
				[
					taskId, data.id, data.author, data.authorId, data.desc,
					data.state, data.stateMessage,
					JSON.stringify(data.files || []), JSON.stringify(data.dataJson || {})
				]
			);
			if (data.state === 1) {
				const fileSize = (data.files || []).reduce((sum, f) => sum + (f.fileSize || 0), 0);
				await applyStats(1, fileSize, taskId);
			}
		})
		.catch((err) => console.error('[store] addDownload failed:', err));
}

function updateDownload(taskId: string, postId: string, data: { state?: number; stateMessage?: string; files?: DownloadFile[] }): void {
	// `updateDownload` rewrites every row for the post, so once a state lands the
	// post has a successful record iff that state is 1.
	if (data.state !== undefined) {
		const entry = indexEntry(taskId, postId);
		entry.hasAny = true;
		entry.hasSuccess = data.state === 1;
	}

	void duck
		.write(async () => {
			const current = await duck.get<{ state: number; files_json: string }>(
				'SELECT state, files_json FROM downloads WHERE task_id = ? AND post_id = ? ORDER BY id DESC LIMIT 1',
				[taskId, postId]
			);

			const fields: string[] = [];
			const values: duck.SqlParam[] = [];
			if (data.state !== undefined) { fields.push('state = ?'); values.push(data.state); }
			if (data.stateMessage !== undefined) { fields.push('state_message = ?'); values.push(data.stateMessage); }
			if (data.files !== undefined) { fields.push('files_json = ?'); values.push(JSON.stringify(data.files)); }
			if (fields.length === 0) return;
			values.push(taskId, postId);
			await duck.run(`UPDATE downloads SET ${fields.join(', ')} WHERE task_id = ? AND post_id = ?`, values);

			if (data.state !== undefined && current) {
				const wasSuccess = current.state === 1;
				const isNowSuccess = data.state === 1;
				if (!wasSuccess && isNowSuccess) {
					const fileSize = (data.files || safeJsonParse<DownloadFile[]>(current.files_json, []))
						.reduce((sum, f) => sum + (f.fileSize || 0), 0);
					await applyStats(1, fileSize, taskId);
				} else if (wasSuccess && !isNowSuccess) {
					const oldFiles = safeJsonParse<DownloadFile[]>(current.files_json, []);
					const fileSize = oldFiles.reduce((sum, f) => sum + (f.fileSize || 0), 0);
					await applyStats(-1, -fileSize, taskId);
				}
			}
		})
		.catch((err) => console.error('[store] updateDownload failed:', err));
}

async function applyStats(completedDelta: number, sizeDelta: number, taskId?: string): Promise<void> {
	await duck.run(
		`UPDATE stats SET completed_count = completed_count + ?, total_size = greatest(0, total_size + ?), updated_at = strftime(now(), '%Y-%m-%d %H:%M:%S') WHERE id = 1`,
		[completedDelta, sizeDelta]
	);
	if (taskId !== undefined) {
		await duck.run(
			`UPDATE tasks SET total_size = greatest(0, total_size + ?) WHERE id = ?`,
			[sizeDelta, taskId]
		);
	}
}

async function fixStaleDownloading(taskId: string): Promise<number> {
	return duck.run(
		`UPDATE downloads SET state = 2, state_message = ? WHERE task_id = ? AND state = 3`,
		['status.interrupted', taskId]
	);
}

async function resetStaleRunStates(): Promise<number> {
	return duck.write(() =>
		duck.run(`UPDATE tasks SET run_state = 0 WHERE run_state = 1`)
	);
}

async function getDownloads(taskId: string, limit?: number, offset?: number): Promise<{ total: number; items: DownloadRecord[] }> {
	const total = await duck.count('SELECT count(*) AS c FROM downloads WHERE task_id = ?', [taskId]);
	const columns = `id, task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at`;
	const rows = limit !== undefined
		? await duck.all<Record<string, unknown>>(
			`SELECT ${columns} FROM downloads WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
			[taskId, limit, offset || 0]
		)
		: await duck.all<Record<string, unknown>>(
			`SELECT ${columns} FROM downloads WHERE task_id = ? ORDER BY created_at DESC, id DESC`,
			[taskId]
		);
	const items = rows.map((r) => ({
		id: r.id as number,
		post_id: r.post_id as string,
		author: r.author as string,
		author_id: r.author_id as string,
		desc: r.desc as string,
		state: r.state as number,
		state_message: r.state_message as string,
		files: safeJsonParse<DownloadFile[]>(r.files_json, []),
		data_json: safeJsonParse<Record<string, unknown>>(r.data_json, {}),
		created_at: r.created_at as string
	}));
	return { total, items };
}

/**
 * Load only the file list and author folder for a single download record.
 *
 * Media previews need `files_json` and nothing else, so this deliberately skips
 * `data_json` (the large raw metadata blob) and stops at one row instead of
 * scanning and parsing every download for the task. The author fields let the
 * caller disambiguate identical filenames across download subdirectories.
 */
async function getDownloadByPost(taskId: string, postId: string): Promise<{ files: DownloadFile[]; author: string; authorId: string } | null> {
	const row = await duck.get<{ files_json: string; author: string; author_id: string }>(
		'SELECT files_json, author, author_id FROM downloads WHERE task_id = ? AND post_id = ? ORDER BY id DESC LIMIT 1',
		[taskId, postId]
	);
	if (!row) return null;
	return {
		files: safeJsonParse<DownloadFile[]>(row.files_json, []),
		author: row.author || '',
		authorId: row.author_id || '',
	};
}

async function clearDownloads(taskId: string): Promise<void> {
	await duck.write(() => duck.run('DELETE FROM downloads WHERE task_id = ?', [taskId]));
	dropTaskIndex(taskId);
}

function hasPostDownload(taskId: string, postId: string): boolean {
	if (!postId) return false;
	return postIndex.get(taskId)?.get(postId)?.hasAny ?? false;
}

function hasSuccessfulDownload(taskId: string, postId: string): boolean {
	if (!postId) return false;
	return postIndex.get(taskId)?.get(postId)?.hasSuccess ?? false;
}

// ─── Stats ──────────────────────────────────────────────────────────

async function getAllTaskStats(): Promise<{ totalCompleted: number; totalSize: number; taskRunsSuccess: number; taskRunsFailed: number }> {
	const row = await duck.get<Record<string, number>>(
		'SELECT completed_count, total_size, task_runs_success, task_runs_failed FROM stats WHERE id = 1'
	);
	return {
		totalCompleted: row?.completed_count || 0,
		totalSize: row?.total_size || 0,
		taskRunsSuccess: row?.task_runs_success || 0,
		taskRunsFailed: row?.task_runs_failed || 0,
	};
}

function updateStats(completedDelta: number, sizeDelta: number): void {
	void duck.write(() => applyStats(completedDelta, sizeDelta)).catch((err) => console.error('[store] updateStats failed:', err));
}

function updateTaskRunStats(success: boolean): void {
	const field = success ? 'task_runs_success' : 'task_runs_failed';
	void duck
		.write(() =>
			duck.run(`UPDATE stats SET ${field} = ${field} + 1, updated_at = strftime(now(), '%Y-%m-%d %H:%M:%S') WHERE id = 1`)
		)
		.catch((err) => console.error('[store] updateTaskRunStats failed:', err));
}

/**
 * Rebuild the denormalised size counters from the download records.
 *
 * `stats.total_size` and `tasks.total_size` are maintained incrementally, but a
 * counter that arrived through the SQLite upgrade could exceed 2^31 and was
 * silently wrapped into a negative value by the old integer binding. The
 * download records still carry the real per-file sizes, so the counters can
 * always be reconstructed from them.
 */
async function recomputeStats(): Promise<void> {
	const rows = await duck.all<{ task_id: string; files_json: string }>(
		'SELECT task_id, files_json FROM downloads WHERE state = 1'
	);

	const perTask = new Map<string, number>();
	let totalSize = 0;
	for (const row of rows) {
		const size = safeJsonParse<DownloadFile[]>(row.files_json, [])
			.reduce((sum, f) => sum + (f.fileSize || 0), 0);
		totalSize += size;
		perTask.set(row.task_id, (perTask.get(row.task_id) || 0) + size);
	}

	const before = await getAllTaskStats();
	await duck.write(async () => {
		await duck.run('UPDATE tasks SET total_size = 0');
		for (const [taskId, size] of perTask) {
			await duck.run('UPDATE tasks SET total_size = ? WHERE id = ?', [size, taskId]);
		}
		await duck.run(
			`UPDATE stats SET completed_count = ?, total_size = ?, updated_at = strftime(now(), '%Y-%m-%d %H:%M:%S') WHERE id = 1`,
			[rows.length, totalSize]
		);
	});

	console.log(`[store] Recomputed size counters from ${rows.length} successful download(s):`);
	console.log(`[store]   totalSize ${before.totalSize} -> ${totalSize}`);
	console.log(`[store]   completed ${before.totalCompleted} -> ${rows.length}`);
}

// ─── Logs ───────────────────────────────────────────────────────────

function addLog(taskId: string, level: string, message: string): void {
	void duck
		.write(() =>
			duck.run(
				`INSERT INTO logs (id, level, task_id, message) SELECT coalesce(max(id), 0) + 1, ?, ?, ? FROM logs`,
				[level, taskId, message]
			)
		)
		.catch((err) => console.error('[store] addLog failed:', err));
}

function addSystemLog(level: string, message: string): void {
	addLog('', level, message);
}

async function getLogs(taskId: string, limit = 100, offset = 0): Promise<{ total: number; items: Array<{ id: number; level: string; time: string; message: string }> }> {
	const total = await duck.count('SELECT count(*) AS c FROM logs WHERE task_id = ?', [taskId]);
	const items = await duck.all<{ id: number; level: string; time: string; message: string }>(
		'SELECT * FROM logs WHERE task_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', [taskId, limit, offset]
	);
	return { total, items };
}

async function getAllLogs(limit = 50, offset = 0, level?: string): Promise<{ total: number; items: Array<{ id: number; level: string; time: string; message: string; taskName: string }> }> {
	const whereClause = level ? ' WHERE l.level = ?' : '';
	const countSql = 'SELECT count(*) AS c FROM logs l' + whereClause;
	const querySql = `SELECT l.id, l.level, l.time, l.message, CASE WHEN l.task_id = '' THEN '' ELSE COALESCE(t.name, l.task_id) END AS taskName FROM logs l LEFT JOIN tasks t ON l.task_id = t.id${whereClause} ORDER BY l.id DESC LIMIT ? OFFSET ?`;

	const total = level ? await duck.count(countSql, [level]) : await duck.count(countSql);
	const rows = level
		? await duck.all<{ id: number; level: string; time: string; message: string; taskName: string | null }>(querySql, [level, limit, offset])
		: await duck.all<{ id: number; level: string; time: string; message: string; taskName: string | null }>(querySql, [limit, offset]);
	return { total, items: rows.map((r) => ({ ...r, taskName: r.taskName || '' })) };
}

async function clearLogs(): Promise<void> {
	await duck.write(() => duck.run('DELETE FROM logs'));
}

// ─── Unified Downloads ──────────────────────────────────────────────

function mapUnifiedRow(r: Record<string, unknown>, taskMap: Map<string, { name: string; site: string }>): DownloadRecord & { taskId: string; taskName: string; taskSite: string } {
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

async function getUnifiedDownloads(limit: number, cursor?: string): Promise<{ items: Array<DownloadRecord & { taskId: string; taskName: string; taskSite: string }>; nextCursor: string | null }> {
	const taskMap = new Map<string, { name: string; site: string }>();
	for (const t of await getTasks()) taskMap.set(t.id, { name: t.name, site: t.site });

	const rows = cursor
		? await duck.all<Record<string, unknown>>(
			`SELECT * FROM downloads WHERE (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?`,
			[...parseCursor(cursor), limit + 1]
		)
		: await duck.all<Record<string, unknown>>(
			`SELECT * FROM downloads ORDER BY created_at DESC, id DESC LIMIT ?`,
			[limit + 1]
		);

	const items = rows.slice(0, limit).map((r) => mapUnifiedRow(r, taskMap));
	const hasMore = rows.length > limit;
	const lastRow = items[items.length - 1];
	const nextCursor = hasMore && lastRow ? JSON.stringify({ created_at: lastRow.created_at, id: lastRow.id }) : null;
	return { items, nextCursor };
}

function parseCursor(cursor: string): [string, string, number] {
	try {
		const c = JSON.parse(cursor) as { created_at: string; id: number };
		return [c.created_at, c.created_at, c.id];
	} catch {
		throw new Error('Invalid cursor');
	}
}

export type { Task, DownloadData, DownloadRecord, DownloadFile };
export {
	init, getTasks, getTask, addTask, generateTaskId, updateTask, setTaskRunState,
	deleteTask, addDownload, updateDownload, fixStaleDownloading, resetStaleRunStates, getDownloads,
	getDownloadByPost, clearDownloads, hasPostDownload, hasSuccessfulDownload, getAllTaskStats,
	updateStats, updateTaskRunStats, getUnifiedDownloads, toggleTaskPause,
	addLog, addSystemLog, getLogs, getAllLogs, clearLogs
};
