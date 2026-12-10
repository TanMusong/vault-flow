import path from 'path';
import fs from 'fs';
import * as duck from './duck';
import { config } from '../config/manager';
import { SCHEMA } from './schema';
import { verifyDatabaseIntegrity, setCorruptionListener } from './corruption';
import { loadPostIndex } from './post-index';
import * as taskStore from './task-store';
import * as downloadStore from './download-store';
import * as logStore from './log-store';
import * as statsStore from './stats-store';

/**
 * Public store surface. The domain logic lives in task-/download-/log-/stats-
 * store modules; this barrel keeps the single import path (`import * as
 * store from '../db/store'`) and owns init.
 */

function ensureDir(dir: string): void {
	if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * Sequence-backed ids replace the old `coalesce(max(id),0)+1` inserts.
 * DuckDB has no setval, so the start is seeded from the current max — this
 * also migrates legacy tables whose rows predate the sequence.
 */
async function ensureSequence(name: string, table: string): Promise<void> {
	const row = await duck.get<{ max: number | bigint | null }>(`SELECT max(id) AS max FROM ${table}`);
	const max = Number(row?.max ?? 0) || 0;
	await duck.exec(`CREATE SEQUENCE IF NOT EXISTS ${name} START ${max + 1}`);
}

async function init(): Promise<void> {
	ensureDir(config.databaseDir);
	const dbPath = path.join(config.databaseDir, 'vault-flow.duckdb');

	await duck.open(dbPath);
	await duck.exec(SCHEMA);

	await duck.exec(`INSERT INTO stats (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM stats WHERE id = 1)`);
	await ensureSequence('downloads_id_seq', 'downloads');
	await ensureSequence('logs_id_seq', 'logs');

	// Fail fast on torn/corrupt storage blocks instead of booting into a
	// zombie state where every write fails (see verifyDatabaseIntegrity).
	await verifyDatabaseIntegrity();

	await loadPostIndex();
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
