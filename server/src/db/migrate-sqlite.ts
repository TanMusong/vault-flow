import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import * as duck from './duck';

const LEGACY_DB_NAME = 'vault-flow.db';
const MARKER_KEY = 'sqlite_migrated_at';

/** Columns that make up the current `tasks` shape. */
const TASK_COLUMNS = ['id', 'name', 'site', 'paused', 'interval', 'config', 'next_run', 'last_state', 'run_state', 'total_size'] as const;

/**
 * Columns from older task schemas. They are no longer first-class columns but
 * their values must survive the upgrade, so they are folded into `config._legacy`.
 */
const LEGACY_TASK_COLUMNS = [
	'cookies', 'custom_config_json', 'download_path', 'max_concurrent', 'timeout',
	'max_retries', 'proxy_enabled', 'proxy_type', 'proxy_host', 'proxy_port', 'user_id',
];

export interface MigrationResult {
	migrated: boolean;
	reason: string;
	counts?: Record<string, number>;
	backupPath?: string;
}

function tableColumns(db: DatabaseSync, table: string): string[] {
	const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
	return rows.map((r) => r.name);
}

function tableExists(db: DatabaseSync, table: string): boolean {
	const row = db
		.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
		.get(table) as { name: string } | undefined;
	return !!row;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
	if (typeof raw !== 'string' || !raw) return fallback;
	try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function readLegacyTasks(db: DatabaseSync): Array<Record<string, unknown>> {
	const cols = tableColumns(db, 'tasks');
	const present = TASK_COLUMNS.filter((c) => cols.includes(c));
	const legacyPresent = LEGACY_TASK_COLUMNS.filter((c) => cols.includes(c));
	// Legacy columns must be selected too, otherwise their values are unreadable.
	const rows = db.prepare(`SELECT ${[...present, ...legacyPresent].join(', ')} FROM tasks`).all() as Array<Record<string, unknown>>;

	return rows.map((row) => {
		const task: Record<string, unknown> = {
			id: row.id,
			name: row.name ?? 'Unnamed',
			site: row.site ?? '',
			paused: row.paused ?? 0,
			interval: row.interval ?? 1800,
			next_run: row.next_run ?? null,
			last_state: row.last_state ?? 0,
			run_state: row.run_state ?? 0,
			total_size: row.total_size ?? 0,
		};

		const config = safeJsonParse<Record<string, unknown>>(row.config, {});

		// Preserve any retired columns instead of dropping their data.
		if (legacyPresent.length > 0) {
			const legacy: Record<string, unknown> = {};
			for (const col of legacyPresent) {
				const value = row[col];
				if (value !== null && value !== undefined) legacy[col] = value;
			}
			if (Object.keys(legacy).length > 0) {
				config._legacy = legacy;
				console.log(`[migrate] Preserved ${Object.keys(legacy).length} retired task column(s) in config._legacy`);
			}
		}

		task.config = JSON.stringify(config);
		return task;
	});
}

function readRows(db: DatabaseSync, table: string): Array<Record<string, unknown>> {
	if (!tableExists(db, table)) return [];
	return db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
}

function readStats(db: DatabaseSync): Record<string, unknown> | null {
	if (!tableExists(db, 'stats')) return null;
	const row = db.prepare('SELECT * FROM stats WHERE id = 1').get() as Record<string, unknown> | undefined;
	return row ?? null;
}

async function countInDuck(table: string): Promise<number> {
	return duck.count(`SELECT count(*) AS c FROM ${table}`);
}

/**
 * One-shot upgrade path: copy a pre-DuckDB `vault-flow.db` into the DuckDB
 * database, then keep the SQLite file as a backup.
 *
 * Guarantees:
 *  - runs at most once (guarded by a marker in the `meta` table);
 *  - never overwrites an already-populated DuckDB that lacks the marker;
 *  - never deletes the source — it is renamed to a timestamped backup;
 *  - on any failure the marker is left unset and the source is untouched, so
 *    the next startup retries instead of silently losing data.
 */
export async function migrateSqliteToDuck(databaseDir: string): Promise<MigrationResult> {
	const legacyPath = path.join(databaseDir, LEGACY_DB_NAME);

	if (!fs.existsSync(legacyPath)) {
		return { migrated: false, reason: 'no legacy sqlite database' };
	}

	const marker = await duck.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [MARKER_KEY]);
	if (marker) {
		return { migrated: false, reason: 'already migrated' };
	}

	// A populated DuckDB without the marker means this is not a fresh upgrade.
	// Refuse rather than risk double-importing or clobbering live data.
	for (const table of ['tasks', 'downloads', 'logs']) {
		const n = await countInDuck(table);
		if (n > 0) {
			return { migrated: false, reason: `duckdb table "${table}" already has ${n} row(s) without migration marker` };
		}
	}

	const sqlite = new DatabaseSync(legacyPath, { readOnly: true });
	try {
		const tasks = tableExists(sqlite, 'tasks') ? readLegacyTasks(sqlite) : [];
		const downloads = readRows(sqlite, 'downloads');
		const logs = readRows(sqlite, 'logs');
		const stats = readStats(sqlite);

		console.log(`[migrate] Importing legacy SQLite data: ${tasks.length} tasks, ${downloads.length} downloads, ${logs.length} logs`);

		try {
			for (const t of tasks) {
				await duck.run(
					`INSERT INTO tasks (id, name, site, paused, "interval", config, next_run, last_state, run_state, total_size)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					[
						t.id as string,
						t.name as string,
						t.site as string,
						t.paused as number,
						t.interval as number,
						t.config as string,
						t.next_run as string | null,
						t.last_state as number,
						t.run_state as number,
						t.total_size as number,
					],
				);
			}

			for (const d of downloads) {
				await duck.run(
					`INSERT INTO downloads (id, task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					[
						d.id as number,
						d.task_id as string,
						(d.post_id ?? '') as string,
						(d.author ?? '') as string,
						(d.author_id ?? '') as string,
						(d.desc ?? '') as string,
						(d.state ?? 0) as number,
						(d.state_message ?? '') as string,
						(d.files_json ?? '[]') as string,
						(d.data_json ?? '{}') as string,
						(d.created_at ?? '') as string,
					],
				);
			}

			for (const l of logs) {
				await duck.run(
					`INSERT INTO logs (id, level, time, task_id, message) VALUES (?, ?, ?, ?, ?)`,
					[
						l.id as number,
						(l.level ?? 'error') as string,
						(l.time ?? '') as string,
						(l.task_id ?? '') as string,
						l.message as string,
					],
				);
			}

			if (stats) {
				await duck.run(
					`INSERT INTO stats (id, completed_count, total_size, task_runs_success, task_runs_failed, updated_at)
					 VALUES (1, ?, ?, ?, ?, ?)`,
					[
						(stats.completed_count ?? 0) as number,
						(stats.total_size ?? 0) as number,
						(stats.task_runs_success ?? 0) as number,
						(stats.task_runs_failed ?? 0) as number,
						(stats.updated_at ?? '') as string,
					],
				);
			}

			// Verify the copy before declaring success.
			const counts: Record<string, number> = {};
			for (const [table, expected] of [['tasks', tasks.length], ['downloads', downloads.length], ['logs', logs.length]] as const) {
				const actual = await countInDuck(table);
				counts[table] = actual;
				if (actual !== expected) {
					throw new Error(`migration verification failed for "${table}": expected ${expected} row(s), found ${actual}`);
				}
			}

			await duck.run('INSERT INTO meta (key, value) VALUES (?, ?)', [MARKER_KEY, new Date().toISOString()]);
			await duck.run('INSERT INTO meta (key, value) VALUES (?, ?)', ['sqlite_source_counts', JSON.stringify(counts)]);

			// Keep the source around — rename rather than delete so a bad import is recoverable.
			const backupPath = renameLegacyFiles(databaseDir, legacyPath);
			console.log(`[migrate] SQLite → DuckDB migration complete (${JSON.stringify(counts)}). Legacy database kept at ${backupPath}`);

			return { migrated: true, reason: 'migrated', counts, backupPath };
		} catch (err) {
			// Leave the DuckDB side empty so the next startup can retry the import.
			// The legacy file is untouched and the marker is unset.
			await rollback();
			throw err;
		}
	} finally {
		try { sqlite.close(); } catch { /* ignore */ }
	}
}

async function rollback(): Promise<void> {
	for (const table of ['tasks', 'downloads', 'logs', 'stats', 'meta']) {
		try { await duck.run(`DELETE FROM ${table}`); } catch { /* ignore */ }
	}
	console.error('[migrate] Import rolled back; legacy SQLite file left in place for retry');
}

/**
 * Locate the pre-DuckDB database: the untouched original if a migration never
 * completed, otherwise the newest timestamped backup kept by a successful one.
 */
function findLegacyFile(databaseDir: string): string | null {
	const live = path.join(databaseDir, LEGACY_DB_NAME);
	if (fs.existsSync(live)) return live;

	let newest: string | null = null;
	try {
		for (const name of fs.readdirSync(databaseDir)) {
			if (!name.startsWith(`${LEGACY_DB_NAME}.migrated-`)) continue;
			if (name.endsWith('-wal') || name.endsWith('-shm')) continue;
			if (!newest || name > newest) newest = name;
		}
	} catch {
		return null;
	}
	return newest ? path.join(databaseDir, newest) : null;
}

/**
 * Put the size counters back to their pre-upgrade values, read straight from the
 * legacy SQLite file.
 *
 * The counters are denormalised aggregates maintained incrementally, so they are
 * not reproducible from the download rows alone — `files_json` may under-report
 * sizes for older records. The legacy file is the authoritative snapshot and the
 * upgrade always keeps one, so prefer it over recomputation.
 *
 * Returns false when no legacy file is available and the caller should fall back
 * to rebuilding the counters from the download records.
 */
export async function restoreCountersFromLegacy(databaseDir: string): Promise<boolean> {
	const legacyPath = findLegacyFile(databaseDir);
	if (!legacyPath) return false;

	let sqlite: DatabaseSync;
	try {
		sqlite = new DatabaseSync(legacyPath, { readOnly: true });
	} catch (err) {
		console.error(`[migrate] Could not read legacy database ${legacyPath}: ${(err as Error).message}`);
		return false;
	}

	try {
		if (!tableExists(sqlite, 'stats')) return false;

		const stats = readStats(sqlite);
		if (!stats) return false;

		const taskTotals = tableExists(sqlite, 'tasks')
			? sqlite.prepare('SELECT id, total_size FROM tasks').all() as Array<{ id: string; total_size: number }>
			: [];

		await duck.write(async () => {
			for (const t of taskTotals) {
				await duck.run('UPDATE tasks SET total_size = ? WHERE id = ?', [t.total_size ?? 0, t.id]);
			}
			await duck.run(
				`UPDATE stats SET completed_count = ?, total_size = ?, task_runs_success = ?, task_runs_failed = ? WHERE id = 1`,
				[
					(stats.completed_count ?? 0) as number,
					(stats.total_size ?? 0) as number,
					(stats.task_runs_success ?? 0) as number,
					(stats.task_runs_failed ?? 0) as number,
				]
			);
		});

		console.log(`[migrate] Restored size counters from ${path.basename(legacyPath)}`);
		console.log(`[migrate]   totalSize -> ${stats.total_size ?? 0}, completed -> ${stats.completed_count ?? 0}`);
		return true;
	} catch (err) {
		console.error(`[migrate] Could not restore counters from ${legacyPath}: ${(err as Error).message}`);
		return false;
	} finally {
		try { sqlite.close(); } catch { /* ignore */ }
	}
}

function renameLegacyFiles(databaseDir: string, legacyPath: string): string {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const backupPath = `${legacyPath}.migrated-${stamp}`;

	// Move the sidecars first so a half-renamed WAL can never be picked up.
	for (const suffix of ['-wal', '-shm']) {
		const sidecar = legacyPath + suffix;
		if (fs.existsSync(sidecar)) {
			try { fs.renameSync(sidecar, backupPath + suffix); } catch (err) {
				console.error(`[migrate] Could not move ${sidecar}: ${(err as Error).message}`);
			}
		}
	}

	try {
		fs.renameSync(legacyPath, backupPath);
	} catch (err) {
		// Non-fatal: the data is already in DuckDB and the marker is written.
		console.error(`[migrate] Could not move ${legacyPath} to backup: ${(err as Error).message}`);
		return legacyPath;
	}

	return backupPath;
}
