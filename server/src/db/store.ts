import path from 'path';
import fs from 'fs';
import * as duck from './duck';
import { config } from '../config';
import { CORE_SCHEMA, DOWNLOADS_SCHEMA, LOGS_SCHEMA } from './schema';
import { verifyTableIntegrity, setCorruptionListener } from './corruption';
import { loadPostIndex } from './post-index';
import { migrateLegacySingleFile } from './migrate';
import * as taskStore from './task-store';
import * as downloadStore from './download-store';
import * as logStore from './log-store';
import * as statsStore from './stats-store';

/**
 * Public store surface. The domain logic lives in task-/download-/log-/stats-
 * store modules over the three database files (see duck.ts); this barrel keeps
 * the single import path and owns init: schemas, legacy migration, sequence
 * seeding, integrity probing (with per-file degradation) and the post index.
 */

function ensureDir(dir: string): void {
	if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * Sequence-backed ids replace the old `coalesce(max(id),0)+1` inserts.
 * DuckDB has no setval, so the start is seeded from the current max — this
 * also migrates legacy tables whose rows predate the sequence.
 */
async function ensureSequence(handle: duck.DbHandle, name: string, table: string): Promise<void> {
	const row = await handle.get<{ max: number | bigint | null }>(`SELECT max(id) AS max FROM ${table}`);
	const max = Number(row?.max ?? 0) || 0;
	await handle.exec(`CREATE SEQUENCE IF NOT EXISTS ${name} START ${max + 1}`);
}

/**
 * Quarantine a corrupt disposable database (downloads history can be rebuilt
 * from disk, logs are expendable) and reopen it empty — the other files keep
 * serving. The corrupt file is renamed, never deleted.
 */
async function quarantineDatabase(name: duck.DbName, handle: duck.DbHandle, file: string, schema: string): Promise<void> {
	await duck.closeDatabase(name);
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	fs.renameSync(file, `${file}.corrupt-${stamp}`);
	const wal = `${file}.wal`;
	if (fs.existsSync(wal)) fs.renameSync(wal, `${wal}.corrupt-${stamp}`);
	await duck.openDatabase(name, file);
	await handle.exec(schema);
	console.warn(`[store] ${name} database was corrupt — quarantined to ${path.basename(file)}.corrupt-${stamp} and rebuilt empty`);
}

async function init(): Promise<void> {
	ensureDir(config.databaseDir);
	const coreFile = path.join(config.databaseDir, 'core.duckdb');
	const downloadsFile = path.join(config.databaseDir, 'downloads.duckdb');
	const logsFile = path.join(config.databaseDir, 'logs.duckdb');
	const legacyFile = path.join(config.databaseDir, 'vault-flow.duckdb');
	const needsMigration = !fs.existsSync(coreFile) && fs.existsSync(legacyFile);

	await duck.openDatabase('core', coreFile);
	await duck.core.exec(CORE_SCHEMA);

	// Disposable files: a corrupt downloads/logs database is quarantined and
	// rebuilt empty — even opening it can throw on a torn block.
	if (needsMigration) {
		// Migration fills the files, so open them before copying.
		await openDisposable('downloads', downloadsFile, DOWNLOADS_SCHEMA);
		await openDisposable('logs', logsFile, LOGS_SCHEMA);
		await migrateLegacySingleFile(config.databaseDir);
	} else {
		await openDisposable('downloads', downloadsFile, DOWNLOADS_SCHEMA);
		await openDisposable('logs', logsFile, LOGS_SCHEMA);
	}

	await duck.core.exec(`INSERT INTO stats (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM stats WHERE id = 1)`);
	await ensureSequence(duck.downloads, 'downloads_id_seq', 'downloads');
	await ensureSequence(duck.logs, 'logs_id_seq', 'logs');

	// Fail fast on torn/corrupt storage blocks in core (tasks + stats): those
	// are critical config. A bare `COUNT(*)` would walk straight past a torn
	// block — verifyTableIntegrity reads every column instead.
	try {
		await verifyTableIntegrity(duck.core, ['tasks', 'stats']);
	} catch (err) {
		throw new Error(
			`数据库文件损坏（DuckDB 存储块校验失败）：${coreFile}。` +
			'通常由写入过程中强制断电/杀进程（docker kill、系统休眠、宿主文件共享层丢写等）导致。' +
			'请从备份恢复该文件后重启；如无备份，将 core.duckdb 及其 .wal 移出数据目录后重启可重建（任务配置会丢失，下载文件不受影响）。' +
			`原始错误: ${(err as Error).message}`,
		);
	}

	await loadPostIndex();
}

/** Open a disposable database; quarantine + rebuild when it is corrupt. */
async function openDisposable(name: duck.DbName, file: string, schema: string): Promise<void> {
	try {
		await duck.openDatabase(name, file);
		await (name === 'downloads' ? duck.downloads : duck.logs).exec(schema);
		await verifyTableIntegrity(name === 'downloads' ? duck.downloads : duck.logs, [name]);
	} catch {
		await quarantineDatabase(name, name === 'downloads' ? duck.downloads : duck.logs, file, schema);
		await ensureSequence(name === 'downloads' ? duck.downloads : duck.logs, `${name}_id_seq`, name);
	}
}

export type { Task, DownloadData, DownloadRecord, DownloadFile } from '../types';
export {
	init,
	setCorruptionListener,
};
export const {
	getTasks, getTask, addTask, generateTaskId, updateTask, setTaskRunState,
	deleteTask, toggleTaskPause, resetStaleRunStates,
} = taskStore;
export const {
	addDownload, updateDownload, fixStaleDownloading,
	getDownloadByPost, clearDownloads, hasPostDownload, hasSuccessfulDownload, getUnifiedDownloads,
} = downloadStore;
export const {
	addLog, addSystemLog, getLogs, getAllLogs, clearLogs,
} = logStore;
export const {
	getAllTaskStats, updateStats, updateTaskRunStats, applyStats,
} = statsStore;
