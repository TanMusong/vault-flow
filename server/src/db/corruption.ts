import * as duck from './duck';
import { TABLE_COLUMNS } from './schema';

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
 * Read every column of the given tables once so corrupt storage blocks
 * surface. A bare `COUNT(*)` is answered from DuckDB metadata and would walk
 * straight past a torn block, leaving the app "running" while every write
 * fails (the exact zombie state seen in production).
 */
export async function verifyTableIntegrity(handle: duck.DbHandle, tables: string[]): Promise<void> {
	try {
		for (const table of tables) {
			const cols = TABLE_COLUMNS[table];
			const expr = cols.map((c) => `COALESCE(LENGTH(CAST("${c}" AS VARCHAR)), 0)`).join(' + ');
			await handle.get(`SELECT SUM(${expr}) AS probe FROM "${table}"`);
		}
	} catch (err) {
		const message = (err as Error)?.message || String(err);
		if (/corrupt|checksum/i.test(message)) {
			throw new Error(`存储块校验失败: ${message}`);
		}
		throw err;
	}
}
