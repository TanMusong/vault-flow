import { Router } from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import * as store from '../db/store';
import { config } from '../config';
import { getActivePaths } from '../config';
import { FileIndex } from '../db/file-index';
import { asyncRoute, ApiError } from '../http/errors';

const MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
};

/**
 * Serves downloaded media to the web UI.
 *
 * Two things make this cheap enough to feel instant:
 *  - the download record is fetched by (task_id, post_id) instead of loading and
 *    JSON-parsing every download for the task;
 *  - the file is located through a filename index rather than recursively
 *    scanning the whole download tree on each request.
 *
 * Responses honour HTTP Range so a video can be scrubbed without refetching the
 * entire file.
 */

/** Populated once; download records only store basenames, never paths. */
let downloadIndex: Promise<FileIndex> | null = null;
const providerIndexes = new Map<string, Promise<FileIndex>>();

function downloadIndexLazy(): Promise<FileIndex> {
	if (!downloadIndex) {
		const index = new FileIndex([config.downloadDir]);
		downloadIndex = index.build().then(() => index);
	}
	return downloadIndex;
}

function providerIndexLazy(site: string): Promise<FileIndex> {
	let cached = providerIndexes.get(site);
	if (!cached) {
		const base = path.join(config.providerDir, site);
		const index = new FileIndex([path.join(base, 'config'), path.join(base, 'config', 'downloads')]);
		cached = index.build().then(() => index);
		providerIndexes.set(site, cached);
	}
	return cached;
}

/** Warm the index during boot so the first preview is not the slow one. */
export function warmPreviewIndex(): void {
	// With first-run setup pending the download dir is not known yet; the
	// index is then built lazily on the first preview request instead.
	if (getActivePaths()) {
		void downloadIndexLazy();
	}
}

/**
 * Resolve a filename to an absolute path, preferring the in-memory index and
 * only falling back to a directory walk when the file predates the index or
 * was written after it was built. The walk result is fed back into the index
 * so it is only ever slow once per file.
 */
async function locate(filename: string, site: string, authorId: string, author: string): Promise<string | null> {
	const hint = { authorId, author };

	const main = await downloadIndexLazy();
	const fromMain = await main.lookup(filename, hint);
	if (fromMain) return fromMain;

	const provider = await providerIndexLazy(site);
	const fromProvider = await provider.lookup(filename, hint);
	if (fromProvider) return fromProvider;

	// Not indexed yet: scan once, then remember the result.
	const scanned = await scan(config.downloadDir, filename);
	const fallback = scanned ?? await scanProvider(site, filename);
	if (fallback) {
		(scanned ? main : provider).add(fallback);
	}
	return fallback;
}

/** Recursive search kept as a correctness fallback; the index is the fast path. */
async function scan(dir: string, filename: string): Promise<string | null> {
	let entries: fs.Dirent[];
	try {
		entries = await fs.promises.readdir(dir, { withFileTypes: true });
	} catch {
		return null;
	}
	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isFile()) {
			if (entry.name === filename) return fullPath;
		} else if (entry.isDirectory()) {
			const found = await scan(fullPath, filename);
			if (found) return found;
		}
	}
	return null;
}

async function scanProvider(site: string, filename: string): Promise<string | null> {
	const base = path.join(config.providerDir, site);
	for (const subdir of ['config', path.join('config', 'downloads')]) {
		const found = await scan(path.join(base, subdir), filename);
		if (found) return found;
	}
	return null;
}

/** Stream the file, with Range support so video seeking does not refetch all of it. */
async function send(filePath: string, ext: string, req: Request, res: Response): Promise<void> {
	let stat: fs.Stats;
	try {
		stat = await fs.promises.stat(filePath);
	} catch {
		throw new ApiError(404, 'file not found');
	}

	res.setHeader('Content-Type', MIME_MAP[ext.toLowerCase()] || 'application/octet-stream');
	res.setHeader('Cache-Control', 'public, max-age=86400');
	res.setHeader('Accept-Ranges', 'bytes');
	res.setHeader('Last-Modified', stat.mtime.toUTCString());

	const range = req.headers.range;
	if (!range) {
		res.setHeader('Content-Length', stat.size);
		res.status(200);
		fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
		return;
	}

	const match = /^bytes=(\d*)-(\d*)$/.exec(range);
	if (!match || (match[1] === '' && match[2] === '')) {
		res.setHeader('Content-Range', `bytes */${stat.size}`);
		throw new ApiError(416, 'range not satisfiable');
	}

	// `bytes=-N` means the final N bytes; `bytes=N-` means from N to the end.
	let start: number;
	let end: number;
	if (match[1] === '') {
		const suffix = Number(match[2]);
		start = Math.max(stat.size - suffix, 0);
		end = stat.size - 1;
	} else {
		start = Number(match[1]);
		end = match[2] === '' ? stat.size - 1 : Number(match[2]);
	}

	if (start > end || start >= stat.size) {
		res.setHeader('Content-Range', `bytes */${stat.size}`);
		throw new ApiError(416, 'range not satisfiable');
	}
	end = Math.min(end, stat.size - 1);

	res.status(206);
	res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
	res.setHeader('Content-Length', end - start + 1);
	fs.createReadStream(filePath, { start, end }).on('error', () => res.destroy()).pipe(res);
}

export const previewRouter: Router = Router();

previewRouter.get('/api/tasks/:id/preview/:postId/:filename', asyncRoute(async (req, res) => {
	const taskId = req.params.id;
	const postId = req.params.postId;
	const filename = req.params.filename;

	const task = await store.getTask(taskId);
	if (!task) throw new ApiError(404, 'task not found');

	const record = await store.getDownloadByPost(taskId, postId);
	if (!record) throw new ApiError(404, 'download not found');
	const file = record.files.find(f => f.filename === filename && f.fileStatus === 'success');
	if (!file) throw new ApiError(404, 'file not found');

	const filePath = await locate(filename, task.site, record.authorId, record.author);
	if (!filePath) throw new ApiError(404, 'file not found');

	await send(filePath, path.extname(filename), req, res);
}));
