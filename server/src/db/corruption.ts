import path from 'path';
import * as duck from './duck';
import { config } from '../config/manager';

/**
 * Corruption reporting.
 *
 * A torn write (SIGKILL mid-commit, unreliable fsync on shared folders)
 * leaves checksum-invalid blocks behind. Once that happens every write to
 * the table fails — so besides logging, the listener lets the startup
 * sequence stop the scheduler instead of queueing endless broken work.
 */

type CorruptionListener = (message: string) => void;
let corruptionListener: CorruptionListener | null = null;

export function setCorruptionListener(fn: CorruptionListener): void {
	corruptionListener = fn;
}

export function reportWriteFailure(op: string, err: unknown): void {
	const message = (err as Error)?.message || String(err);
	console.error(`[store] ${op} failed:`, err);
	if (/corrupt|checksum/i.test(message)) corruptionListener?.(message);
}

/**
 * Read every column of every table once so corrupt storage blocks surface at
 * startup. A bare `COUNT(*)` is answered from DuckDB metadata and would walk
 * straight past a torn block, leaving the app "running" while every write
 * fails (the exact zombie state seen in production).
 */
export async function verifyDatabaseIntegrity(): Promise<void> {
	const columns: Record<string, string[]> = {
		tasks: ['id', 'name', 'site', 'paused', 'interval', 'config', 'next_run', 'last_state', 'run_state', 'total_size'],
		downloads: ['id', 'task_id', 'post_id', 'author', 'author_id', 'desc', 'state', 'state_message', 'files_json', 'data_json', 'created_at'],
		logs: ['id', 'level', 'time', 'task_id', 'message'],
		stats: ['id', 'completed_count', 'total_size', 'task_runs_success', 'task_runs_failed', 'updated_at'],
	};
	try {
		for (const [table, cols] of Object.entries(columns)) {
			const expr = cols.map((c) => `COALESCE(LENGTH(CAST("${c}" AS VARCHAR)), 0)`).join(' + ');
			await duck.get(`SELECT SUM(${expr}) AS probe FROM "${table}"`);
		}
	} catch (err) {
		const message = (err as Error)?.message || String(err);
		if (/corrupt|checksum/i.test(message)) {
			throw new Error(
				`数据库文件损坏（DuckDB 存储块校验失败）：${path.join(config.databaseDir, 'vault-flow.duckdb')}。` +
				'通常由写入过程中强制断电/杀进程（docker kill、系统休眠、宿主文件共享层丢写等）导致。' +
				'请从备份恢复该文件后重启；如无备份，将 vault-flow.duckdb 与 vault-flow.duckdb.wal 移出数据目录后重启可重建空库（历史任务与下载记录会丢失，已下载文件不受影响）。' +
				`原始错误: ${message}`,
			);
		}
		throw err;
	}
}
