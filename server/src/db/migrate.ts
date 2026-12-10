import fs from 'fs';
import path from 'path';
import * as duck from './duck';

/**
 * One-time migration from the legacy single `vault-flow.duckdb` into the
 * three-file layout (core / downloads / logs).
 *
 * Downloads rows collapse to ONE row per (task, post) — the latest row. Old
 * installs kept one row per addDownload call and updateDownload rewrote every
 * row of the post identically, so the latest row holds the whole truth.
 * The legacy file is renamed, never deleted.
 */
export async function migrateLegacySingleFile(dataDir: string): Promise<void> {
	const legacy = path.join(dataDir, 'vault-flow.duckdb');
	if (!fs.existsSync(legacy)) return;

	const quote = (p: string) => p.replace(/'/g, "''");
	const attach = `ATTACH '${quote(legacy)}' AS legacy (READ_ONLY)`;

	// core: tasks + stats
	await duck.core.exec(attach);
	try {
		await duck.core.run('INSERT INTO tasks SELECT * FROM legacy.tasks');
		await duck.core.run('INSERT INTO stats SELECT * FROM legacy.stats');
	} finally {
		await duck.core.exec('DETACH legacy');
	}

	// downloads: one row per (task, post)
	await duck.downloads.exec(attach);
	try {
		await duck.downloads.run(
			`INSERT INTO downloads SELECT * FROM legacy.downloads WHERE id IN (
				SELECT max(id) FROM legacy.downloads GROUP BY task_id, post_id
			)`
		);
	} finally {
		await duck.downloads.exec('DETACH legacy');
	}

	// logs: verbatim
	await duck.logs.exec(attach);
	try {
		await duck.logs.run('INSERT INTO logs SELECT * FROM legacy.logs');
	} finally {
		await duck.logs.exec('DETACH legacy');
	}

	// Keep the old file out of the way (never deleted).
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	fs.renameSync(legacy, `${legacy}.migrated-${stamp}`);
	const wal = `${legacy}.wal`;
	if (fs.existsSync(wal)) fs.renameSync(wal, `${wal}.migrated-${stamp}`);
	console.log('[store] migrated legacy single-file database to core/downloads/logs');
}
