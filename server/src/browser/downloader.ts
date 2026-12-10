import fs from 'fs';
import path from 'path';
import * as store from '../db/store';
import { events } from '../events';
import { config } from '../config';
import { DownloadStatus, FileStatus } from '../types';
import type { DownloadData, DownloadFile } from '../types';
import type {
	DownloadRequest,
	DownloadResult,
	DownloadFileResult,
	DownloadFileRequest,
	DownloadEvent,
} from '@vault-flow/provider-api';

/**
 * Central download executor. Providers describe WHAT to download
 * (URL candidates, headers, save paths) via ctx.download(); this module runs
 * the transfers and owns the download-record lifecycle.
 *
 * - Global FILE-level concurrency cap (config.maxConcurrentDownloads, default
 *   5): excess files wait in a queue regardless of which task owns them.
 * - Fixed policy (not configurable per provider): up to 3 attempts per file,
 *   each attempt aborted after 60s without progress.
 * - Per-file `wait`/`complete`/`error` and batch `start`/`end` events are
 *   delivered to the caller's emit callback (ctx.onDownloadEvent listeners).
 */

const RETRY_ATTEMPTS = 3;
const IDLE_TIMEOUT_MS = 60_000;
const RETRY_DELAY_MS = 1_000;

// ── Global file-level slot limiter ──────────────────────────────────

let activeTransfers = 0;
const waitingJobs: Array<() => void> = [];

function acquireSlot(): Promise<void> {
	if (activeTransfers < config.maxConcurrentDownloads) {
		activeTransfers++;
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		waitingJobs.push(() => {
			activeTransfers++;
			resolve();
		});
	});
}

function releaseSlot(): void {
	activeTransfers--;
	const next = waitingJobs.shift();
	if (next) next();
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Path length clamping ────────────────────────────────────────────
//
// Filesystems cap each path component (255 bytes on APFS/ext4, 255 UTF-16
// units on NTFS) and provider-supplied names can embed work descriptions —
// an over-long component fails the file creation outright.

const COMPONENT_BUDGET_BYTES = 200;

function truncateHeadBytes(s: string, maxBytes: number): string {
	let out = '';
	let bytes = 0;
	for (const cp of s) {
		const b = Buffer.byteLength(cp, 'utf8');
		if (bytes + b > maxBytes) break;
		out += cp;
		bytes += b;
	}
	return out;
}

function truncateTailBytes(s: string, maxBytes: number): string {
	const cps = Array.from(s);
	let start = 0;
	let bytes = Buffer.byteLength(s, 'utf8');
	while (start < cps.length && bytes > maxBytes) {
		bytes -= Buffer.byteLength(cps[start], 'utf8');
		start++;
	}
	return cps.slice(start).join('');
}

/** Clamp one filename component: no edge whitespace, keep the extension and the unique tail. */
function clampFileName(name: string): string {
	// Trim first so no leading/trailing whitespace is ever written to disk.
	name = name.trim() || 'file';
	const ext = path.extname(name);
	const stem = name.slice(0, name.length - ext.length);
	const budget = COMPONENT_BUDGET_BYTES - Buffer.byteLength(ext, 'utf8');
	if (Buffer.byteLength(stem, 'utf8') <= budget) return name;
	// Providers put the unique id/index at the tail (`{desc}_{id}_{n}.ext`).
	return (truncateTailBytes(stem, budget) || 'file') + ext;
}

/** Clamp every directory component of a path (head-preserving). */
function clampDirPath(dir: string): string {
	const { root } = path.parse(dir);
	const relDir = dir.slice(root.length);
	const parts = relDir.split(path.sep).filter(Boolean)
		.map((p) => truncateHeadBytes(p, COMPONENT_BUDGET_BYTES) || 'dir');
	return path.join(root, ...parts);
}

/**
 * Normalize the provider-supplied filename and save path together so the
 * download record, the on-disk basename and the preview lookup always agree.
 */
function normalizeFile(file: DownloadFileRequest): DownloadFileRequest {
	const filename = clampFileName(file.filename);
	return { ...file, filename, savePath: path.join(clampDirPath(path.dirname(file.savePath)), filename) };
}


/** Download one URL to `file.savePath` (streamed, idle-timeout per attempt). */
async function transfer(file: DownloadFileRequest, url: string): Promise<number> {
	const controller = new AbortController();
	let idleTimer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
	const resetIdle = () => {
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
	};
	try {
		const resp = await fetch(url, { headers: file.headers, signal: controller.signal });
		if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
		if (!resp.body) throw new Error('empty response body');
		fs.mkdirSync(path.dirname(file.savePath), { recursive: true });
		fs.writeFileSync(file.savePath, new Uint8Array(0));
		const reader = resp.body.getReader();
		let received = 0;
		for (; ;) {
			const { done, value } = await reader.read();
			if (done) break;
			resetIdle();
			if (value && value.length) {
				fs.appendFileSync(file.savePath, value);
				received += value.length;
			}
		}
		return received;
	} finally {
		clearTimeout(idleTimer);
	}
}

function snapshot(files: DownloadFile[]): DownloadFile[] {
	return files.map((f) => ({ ...f }));
}

async function runFile(
	taskId: string,
	postId: string,
	file: DownloadFileRequest,
	index: number,
	recordFiles: DownloadFile[],
	emit: (e: DownloadEvent) => void,
): Promise<DownloadFileResult> {
	emit({ type: 'wait', postId, filename: file.filename });
	await acquireSlot();
	try {
		let lastError = 'all download URLs failed';
		for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
			for (const url of file.urls) {
				try {
					const size = await transfer(file, url);
					recordFiles[index] = {
						...recordFiles[index],
						url,
						fileSize: size,
						fileExpectedSize: Math.max(recordFiles[index].fileExpectedSize, size),
						fileStatus: FileStatus.Success,
					};
					const files = snapshot(recordFiles);
					store.updateDownload(taskId, postId, { files });
					try { events.emitDownloadProgress(taskId, postId, files); } catch { /* SSE must not kill downloads */ }
					emit({ type: 'complete', postId, filename: file.filename, size });
					return { filename: file.filename, success: true, size, url };
				} catch (err) {
					lastError = (err as Error).message || String(err);
				}
			}
			if (attempt < RETRY_ATTEMPTS) await sleep(RETRY_DELAY_MS * attempt);
		}
		// Final failure: drop the partial file so no half-written media remains.
		try { fs.writeFileSync(file.savePath, new Uint8Array(0)); } catch { /* best-effort */ }
		recordFiles[index] = { ...recordFiles[index], fileStatus: FileStatus.Failed };
		const files = snapshot(recordFiles);
		store.updateDownload(taskId, postId, { files });
		try { events.emitDownloadProgress(taskId, postId, files); } catch { /* ignore */ }
		emit({ type: 'error', postId, filename: file.filename, message: lastError });
		return { filename: file.filename, success: false, size: 0, error: lastError };
	} finally {
		releaseSlot();
	}
}

/**
 * Download all files of one work. Creates the download record, runs the
 * transfers through the global file-level queue, aggregates the per-work
 * state into the record, and returns the per-file outcome summary.
 */
export async function download(
	taskId: string,
	request: DownloadRequest,
	emit: (e: DownloadEvent) => void = () => {},
): Promise<DownloadResult> {
	if (request.files.length === 0) {
		// A work with no downloadable files still gets a record (providers no
		// longer write records) — defaulting to a failed "no download urls"
		// entry, overridable via request.emptyOutcome (e.g. "no media" works).
		const outcome = request.emptyOutcome ?? { success: false, message: 'no download urls' };
		const empty: DownloadData = {
			id: request.postId,
			author: request.author ?? '',
			authorId: request.authorId ?? '',
			desc: (request.desc ?? '').trim(),
			state: outcome.success ? DownloadStatus.Success : DownloadStatus.Failed,
			stateMessage: outcome.message,
			files: [],
			dataJson: request.dataJson ?? {},
		};
		store.addDownload(taskId, empty);
		try { events.emitDownloadAdded(taskId, empty); } catch { /* ignore */ }
		emit({ type: 'end', postId: request.postId });
		return { postId: request.postId, files: [], success: outcome.success };
	}

	// Path/name clamping happens once at the boundary: records, transfers and
	// events all see the same (filesystem-safe) names.
	const files = request.files.map(normalizeFile);

	const recordFiles: DownloadFile[] = files.map((f) => ({
		type: f.type,
		filename: f.filename,
		url: f.urls[0] || '',
		fileSize: 0,
		fileExpectedSize: 0,
		fileStatus: FileStatus.Downloading,
	}));

	const record: DownloadData = {
		id: request.postId,
		author: request.author ?? '',
		authorId: request.authorId ?? '',
		desc: (request.desc ?? '').trim(),
		state: DownloadStatus.Downloading,
		stateMessage: '',
		files: snapshot(recordFiles),
		dataJson: request.dataJson ?? {},
	};
	store.addDownload(taskId, record);
	try { events.emitDownloadAdded(taskId, record); } catch { /* SSE must not kill downloads */ }

	emit({ type: 'start', postId: request.postId });

	const results = await Promise.all(
		files.map((file, i) => runFile(taskId, request.postId, file, i, recordFiles, emit)),
	);

	const success = results.every((r) => r.success);
	const failedNames = results.filter((r) => !r.success).map((r) => r.filename).join(', ');
	store.updateDownload(taskId, request.postId, {
		state: success ? DownloadStatus.Success : DownloadStatus.Failed,
		stateMessage: success ? '' : `failed: ${failedNames}`,
		files: snapshot(recordFiles),
	});
	try {
		events.emitDownloadProgress(
			taskId,
			request.postId,
			snapshot(recordFiles),
			success ? DownloadStatus.Success : DownloadStatus.Failed,
		);
	} catch { /* ignore */ }

	emit({ type: 'end', postId: request.postId });
	return { postId: request.postId, files: results, success };
}
