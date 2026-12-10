import * as duck from './duck';

/**
 * Synchronous post index.
 *
 * ProviderContext declares `hasPostDownloadRecord` / `hasSuccessfulDownloadRecord`
 * as synchronous booleans and external providers rely on that. DuckDB has no
 * synchronous query path in Node, so those two answers come from an in-memory
 * index that is maintained synchronously alongside every write.
 */

interface PostEntry {
	hasAny: boolean;
	hasSuccess: boolean;
}

const postIndex = new Map<string, Map<string, PostEntry>>();

export function indexEntry(taskId: string, postId: string): PostEntry {
	let byPost = postIndex.get(taskId);
	if (!byPost) { byPost = new Map(); postIndex.set(taskId, byPost); }
	let entry = byPost.get(postId);
	if (!entry) { entry = { hasAny: false, hasSuccess: false }; byPost.set(postId, entry); }
	return entry;
}

/** Read-only lookup — never creates entries. */
export function getPostEntry(taskId: string, postId: string): PostEntry | undefined {
	return postIndex.get(taskId)?.get(postId);
}

export function dropTaskIndex(taskId: string): void {
	postIndex.delete(taskId);
}

export async function loadPostIndex(): Promise<void> {
	postIndex.clear();
	const rows = await duck.downloads.all<{ task_id: string; post_id: string; has_success: boolean }>(
		`SELECT task_id, post_id, bool_or(state = 1) AS has_success FROM downloads GROUP BY task_id, post_id`
	);
	for (const row of rows) {
		if (!row.post_id) continue;
		const entry = indexEntry(row.task_id, row.post_id);
		entry.hasAny = true;
		entry.hasSuccess = !!row.has_success;
	}
}
