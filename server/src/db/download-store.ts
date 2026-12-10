import * as duck from './duck';
import { safeJsonParse, mapUnifiedRow } from './rows';
import { indexEntry, getPostEntry, dropTaskIndex } from './post-index';
import { applyStats } from './stats-store';
import { reportWriteFailure } from './corruption';
import type { DownloadData, DownloadRecord, DownloadFile } from '../types';

// ─── Downloads (one row per task+post) ──────────────────────────────

export function addDownload(taskId: string, data: DownloadData): void {
	// Update the sync index before yielding so providers that call
	// hasPostDownloadRecord() straight afterwards get the right answer.
	// One row per post: the latest write wins (the record holds one state).
	const entry = indexEntry(taskId, data.id);
	entry.hasAny = true;
	entry.hasSuccess = data.state === 1;

	void duck
		.write(async () => {
			const existing = await duck.downloads.get<{ id: number }>(
				'SELECT id FROM downloads WHERE task_id = ? AND post_id = ?',
				[taskId, data.id],
			);
			if (existing) {
				await duck.downloads.run(
					`UPDATE downloads SET author = ?, author_id = ?, "desc" = ?, state = ?, state_message = ?, files_json = ?, data_json = ? WHERE id = ?`,
					[
						data.author, data.authorId, data.desc,
						data.state, data.stateMessage,
						JSON.stringify(data.files || []), JSON.stringify(data.dataJson || {}),
						existing.id,
					],
				);
			} else {
				await duck.downloads.run(
					`INSERT INTO downloads (id, task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at)
					 VALUES (nextval('downloads_id_seq'), ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime(now(), '%Y-%m-%d %H:%M:%S'))`,
					[
						taskId, data.id, data.author, data.authorId, data.desc,
						data.state, data.stateMessage,
						JSON.stringify(data.files || []), JSON.stringify(data.dataJson || {})
					]
				);
			}
			if (data.state === 1) {
				const fileSize = (data.files || []).reduce((sum, f) => sum + (f.fileSize || 0), 0);
				await applyStats(1, fileSize, taskId);
			}
		})
		.catch((err) => reportWriteFailure('addDownload', err));
}

export function updateDownload(taskId: string, postId: string, data: { state?: number; stateMessage?: string; files?: DownloadFile[] }): void {
	// `updateDownload` rewrites every row for the post, so once a state lands the
	// post has a successful record iff that state is 1.
	if (data.state !== undefined) {
		const entry = indexEntry(taskId, postId);
		entry.hasAny = true;
		entry.hasSuccess = data.state === 1;
	}

	void duck
		.write(async () => {
			const current = await duck.downloads.get<{ state: number; files_json: string }>(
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
			await duck.downloads.run(`UPDATE downloads SET ${fields.join(', ')} WHERE task_id = ? AND post_id = ?`, values);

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
		.catch((err) => reportWriteFailure('updateDownload', err));
}

export async function fixStaleDownloading(taskId: string): Promise<number> {
	return duck.downloads.run(
		`UPDATE downloads SET state = 2, state_message = ? WHERE task_id = ? AND state = 3`,
		['status.interrupted', taskId]
	);
}

/**
 * Load only the file list and author folder for a single download record.
 *
 * Media previews need `files_json` and nothing else, so this deliberately skips
 * `data_json` (the large raw metadata blob) and stops at one row instead of
 * scanning and parsing every download for the task. The author fields let the
 * caller disambiguate identical filenames across download subdirectories.
 */
export async function getDownloadByPost(taskId: string, postId: string): Promise<{ files: DownloadFile[]; author: string; authorId: string } | null> {
	const row = await duck.downloads.get<{ files_json: string; author: string; author_id: string }>(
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

export async function clearDownloads(taskId: string): Promise<void> {
	await duck.write(() => duck.downloads.run('DELETE FROM downloads WHERE task_id = ?', [taskId]));
	dropTaskIndex(taskId);
}

export function hasPostDownload(taskId: string, postId: string): boolean {
	if (!postId) return false;
	return getPostEntry(taskId, postId)?.hasAny ?? false;
}

export function hasSuccessfulDownload(taskId: string, postId: string): boolean {
	if (!postId) return false;
	return getPostEntry(taskId, postId)?.hasSuccess ?? false;
}

// ─── Unified Downloads ──────────────────────────────────────────────

/**
 * Download history — the single query behind the downloads API. Joins task
 * metadata onto each record; `taskId` filters to one task's downloads.
 */
export async function getUnifiedDownloads(opts: { limit: number; offset?: number; taskId?: string }): Promise<{ items: Array<DownloadRecord & { taskId: string; taskName: string; taskSite: string }>; total: number }> {
	const where = opts.taskId ? 'WHERE task_id = ?' : '';
	const params = opts.taskId ? [opts.taskId] : [];
	const total = await duck.downloads.count(`SELECT count(*) AS c FROM downloads ${where}`, params);
	const rows = await duck.downloads.all<Record<string, unknown>>(
		`SELECT * FROM downloads ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
		[...params, opts.limit, opts.offset || 0],
	);
	const taskMap = new Map<string, { name: string; site: string }>();
	// Cross-file read: task names live in core.duckdb. The domains must not
	// import each other (cycle), so the join reads the tasks table directly.
	const taskRows = await duck.core.all<{ id: string; name: string; site: string }>('SELECT id, name, site FROM tasks');
	for (const t of taskRows) taskMap.set(t.id, { name: t.name, site: t.site });
	return { items: rows.map((r) => mapUnifiedRow(r, taskMap)), total };
}
