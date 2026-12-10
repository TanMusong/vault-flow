import { getSite } from './registry';
import { getBrowserContext, removeBrowserContext, saveBrowserStates } from './context-manager';
import { download as runDownload } from './downloader';
import * as store from '../db/store';
import type { TaskResult } from '../types';
import { TaskState } from '../types';
import type { ProviderContext, TaskConfig, DownloadEvent } from '@vault-flow/provider-api';
import { config } from '../config';
import { getLocale } from '../config';
import { events } from '../events';

const APP_VERSION = require('../../package.json').version;
import { providerStorage } from '../provider/provider-storage.service';
import fs from 'fs';
import path from 'path';
const runningTasks = new Set<string>();
// In-memory run progress (processed/total) so refreshed pages can restore it
// from the task API instead of waiting for the next SSE progress event.
const taskProgress = new Map<string, { processed: number; total: number }>();

function isRunning(taskId: string): boolean { return runningTasks.has(taskId); }
function getRunningCount(): number { return runningTasks.size; }
function getTaskProgress(taskId: string): { processed: number; total: number } | null {
	return taskProgress.get(taskId) ?? null;
}

function createProviderContext(taskId: string, cfg: TaskConfig, site: string, storageOverride?: ProviderContext['storage']): ProviderContext {
	// Per-run download event listeners (ctx.onDownloadEvent subscriptions).
	const downloadListeners = new Set<(event: DownloadEvent) => void>();
	return {
		taskId,
		config: cfg,
		downloadDir: config.downloadDir,
		locale: getLocale(),
		version: APP_VERSION,
		// Key is prefixed with the site so different providers can never share a context.
		getBrowserContext: (key: string) => getBrowserContext(`${site}/${key}`),
		storage: storageOverride ?? {
			get: <T = unknown>(key: string) => providerStorage.get<T>(taskId, key),
			set: <T = unknown>(key: string, value: T) => providerStorage.set<T>(taskId, key, value),
			remove: (key: string) => providerStorage.remove(taskId, key),
			keys: () => providerStorage.keys(taskId),
			clear: () => providerStorage.clear(taskId),
		},
		// The core executes downloads (bounded concurrency, retries, records);
		// providers only describe what to download and observe the events.
		download: (request) => runDownload(taskId, request, (event) => {
			for (const listener of [...downloadListeners]) {
				try { listener(event); } catch { /* listener errors must not kill downloads */ }
			}
		}),
		onDownloadEvent: (handler) => {
			downloadListeners.add(handler);
			return () => downloadListeners.delete(handler);
		},
		emitTaskProgress: (processed: number, total: number) => {
			taskProgress.set(taskId, { processed, total });
			try { events.emitTaskProgress(taskId, processed, total); } catch { /* ignore */ }
		},
		emitQrcodeUpdate: (image: string) => {
			try { events.emitQrcodeUpdate(taskId, image); } catch { /* ignore */ }
		},
		emitQrcodeScanResult: (result: { status: string; cookies?: string; message?: string }) => {
			try { events.emitQrcodeScanResult(taskId, result); } catch { /* ignore */ }
		},
		hasSuccessfulDownloadRecord: (postId: string) => store.hasSuccessfulDownload(taskId, postId),
		hasPostDownloadRecord: (postId: string) => store.hasPostDownload(taskId, postId),
		addLog: (level: string, message: string) => store.addLog(taskId, level, message),
		saveConfig: (cfg: TaskConfig) => {
			// ProviderContext requires a synchronous callback; the write itself is
			// queued on the store's serialized write chain.
			void store.updateTask(taskId, { config: cfg }).catch((err) => console.error('[runner] saveConfig failed:', (err as Error).message));
		},
		fs: {
			existsSync: (p: string) => fs.existsSync(p),
			mkdirSync: (p: string, opts?: { recursive?: boolean }) => fs.mkdirSync(p, opts),
			readFileSync: (p: string) => fs.readFileSync(p, 'utf-8'),
			// Binary-safe: encoding is ignored for Uint8Array data, so providers
			// can stream media chunks to disk without buffering whole files.
			writeFileSync: (p: string, data: string | Uint8Array) => fs.writeFileSync(p, data),
			appendFileSync: (p: string, data: string | Uint8Array) => fs.appendFileSync(p, data),
		},
		path: {
			join: (...paths: string[]) => path.join(...paths),
		},
	};
}

async function runTask(taskId: string): Promise<TaskResult> {
	if (runningTasks.has(taskId)) throw new Error('error.task_running');
	// Capacity is enforced in the same synchronous block as the claim — the
	// scheduler's earlier check can race other ticks (TOCTOU).
	if (runningTasks.size >= config.maxRunningTasks) throw new Error('error.no_slot');
	// Reserve the slot synchronously before any await.
	runningTasks.add(taskId);
	try {
		const task = await store.getTask(taskId);
		if (!task) throw new Error(`Task ${taskId} not found`);
		if (task.paused) throw new Error(`Task ${taskId} is paused`);
		if (task.last_state === TaskState.LoginExpired) throw new Error(`Task ${taskId} login expired`);
		const registered = getSite(task.site);
		if (!registered) throw new Error(`Site "${task.site}" not registered`);
		const site = registered.provider;
		if (!site) throw new Error(`Site "${task.site}" not installed`);

		await store.setTaskRunState(taskId, { nextRun: new Date().toISOString(), run_state: 1 });
		events.emitTaskStarted(taskId, task.name);

		try {
			const ctx = createProviderContext(taskId, task.config, task.site);
			const result = await site.executeTask(ctx);

			if (result.state === TaskState.LoginExpired) {
				// Login expired: clear the schedule timer (like paused) until the user re-logs in.
				await store.setTaskRunState(taskId, { last_state: result.state, nextRun: null, run_state: 0 });
				store.addLog(taskId, 'warn', `Task login expired: ${task.name}`);
				events.emitTaskCompleted(taskId, result);
				return result;
			}

			await store.setTaskRunState(taskId, { last_state: result.state, nextRun: new Date(Date.now() + (task.interval || 1800) * 1000).toISOString(), run_state: 0 });
			store.updateTaskRunStats(result.state === 1);
			store.addLog(taskId, 'info', `Task completed: ${task.name}, downloaded ${result.downloaded}, failed ${result.failed}, duration ${result.duration}ms`);
			events.emitTaskCompleted(taskId, result);
			return result;

		} catch (err) {
			const message = (err as Error).message;
			store.addLog(taskId, 'error', message);
			await store.setTaskRunState(taskId, { last_state: 0, run_state: 0 });
			store.updateTaskRunStats(false);
			events.emitTaskFailed(taskId, message);
			throw err;
		}
	} finally {
		// Persist any browser login state touched by the task before releasing the slot.
		await saveBrowserStates().catch(() => { });
		runningTasks.delete(taskId);
		taskProgress.delete(taskId);
	}
}

async function addTask(siteId: string, config: TaskConfig, taskId: string): Promise<{ name: string }> {
	const registered = getSite(siteId);
	if (!registered) throw new Error(`Site "${siteId}" not registered`);
	const site = registered.provider;
	if (!site) throw new Error(`Site "${siteId}" not installed`);

	const ctx = createProviderContext(taskId, config, siteId);
	const result = await site.addTask(ctx);

	if (!result.success) {
		throw new Error(result.message);
	}

	return { name: result.name };
}

/**
 * Dry-run of provider.addTask for config verification: storage is an in-memory
 * map (nothing touches disk, no cleanup step) and the browser context uses a
 * stable per-site key so repeated verifies reuse one context instead of
 * leaking one per attempt.
 */
async function verifyTask(siteId: string, config: TaskConfig): Promise<{ name: string }> {
	const registered = getSite(siteId);
	if (!registered) throw new Error(`Site "${siteId}" not registered`);
	const site = registered.provider;
	if (!site) throw new Error(`Site "${siteId}" not installed`);

	const mem = new Map<string, unknown>();
	const storage: ProviderContext['storage'] = {
		get: <T>(key: string) => mem.get(key) as T | undefined,
		set: <T>(key: string, value: T) => { void mem.set(key, value); },
		remove: (key: string) => { void mem.delete(key); },
		keys: () => [...mem.keys()],
		clear: () => { mem.clear(); },
	};
	const ctx = createProviderContext(`verify-${siteId}`, config, siteId, storage);
	const result = await site.addTask(ctx);

	if (!result.success) {
		throw new Error(result.message);
	}

	return { name: result.name };
}

/**
 * Write a cookie header string ("a=b; c=d") into the task's persisted
 * BrowserContext. Cookies are the login state: they are never stored in
 * task config. Domains come from the provider manifest's cookieDomains.
 */
async function applyLoginCookies(siteId: string, taskId: string, cookies: string): Promise<void> {
	const registered = getSite(siteId);
	const domains = (registered?.manifest as { cookieDomains?: string[] } | undefined)?.cookieDomains;
	const domain = domains?.[0];
	if (!domain) throw new Error(`Site "${siteId}" has no cookieDomains configured`);
	const parsed = cookies.split(';').map(c => c.trim()).filter(Boolean).map(pair => {
		const [name, ...valueParts] = pair.split('=');
		return { name: name.trim(), value: valueParts.join('=').trim(), domain, path: '/' };
	}).filter(c => c.name && c.value);
	if (parsed.length === 0) throw new Error('No valid cookies provided');
	const context = await getBrowserContext(`${siteId}/${taskId}`);
	await context.addCookies(parsed);
	await saveBrowserStates().catch(() => { });
}

/**
 * Re-login for a task: optionally write cookies into the task's BrowserContext
 * and/or overlay credential config, then verify login through the provider's
 * addTask (the login-verification hook). On success the login-expired state is
 * cleared and the task is unpaused; the caller reschedules it.
 */
async function loginTask(taskId: string, opts: { cookies?: string; config?: Record<string, unknown> } = {}): Promise<{ name: string }> {
	const task = await store.getTask(taskId);
	if (!task) throw new Error(`Task ${taskId} not found`);
	if (opts.cookies) await applyLoginCookies(task.site, taskId, opts.cookies);
	const merged: TaskConfig = { ...task.config, ...(opts.config || {}) };
	const { name } = await addTask(task.site, merged, taskId);
	if (opts.config) {
		await store.updateTask(taskId, { config: merged });
	}
	await store.setTaskRunState(taskId, { last_state: TaskState.Success, nextRun: null, run_state: 0 });
	if (task.paused) await store.updateTask(taskId, { paused: false });
	return { name };
}

/**
 * Drop browser state and provider storage for a task that was never created
 * (abandoned new-task dialog, failed create, cancelled QR session).
 */
async function cleanupIfUncreated(siteId: string, taskId: string): Promise<void> {
	const task = await store.getTask(taskId);
	if (task) return;
	await removeBrowserContext(`${siteId}/${taskId}`).catch(() => { });
	providerStorage.deleteStorageFile(taskId);
}

async function deleteTask(taskId: string): Promise<void> {
	const task = await store.getTask(taskId);
	if (!task) throw new Error(`Task ${taskId} not found`);
	// Tolerate missing/broken providers so tasks can always be cleaned up.
	const registered = getSite(task.site);
	const site = registered?.provider;
	if (site) {
		const ctx = createProviderContext(taskId, task.config, task.site);
		const result = await site.deleteTask(ctx, taskId);
		if (!result.success) {
			throw new Error(result.message);
		}
	}
	// Task is going away: drop its persisted browser state (context keyed by taskId).
	await removeBrowserContext(`${task.site}/${taskId}`).catch(() => { });
}

async function updateTaskConfig(taskId: string, newConfig?: Record<string, unknown>): Promise<void> {
	const task = await store.getTask(taskId);
	if (!task) throw new Error(`Task ${taskId} not found`);
	const registered = getSite(task.site);
	if (!registered) throw new Error(`Site "${task.site}" not registered`);
	const site = registered.provider;
	if (!site) throw new Error(`Site "${task.site}" not installed`);

	const ctx = createProviderContext(taskId, newConfig ?? task.config, task.site);
	await site.onTaskConfigUpdate(ctx, taskId);
}

/**
 * Start a QR login session on `siteId` bound to `taskId` (pre-generated for new
 * tasks, existing id for task config editing). Returns the first QR image.
 * The context is reset first so the login page always starts signed-out.
 */
async function getQrcode(siteId: string, taskId: string, cfg: TaskConfig): Promise<{ image: string }> {
	const registered = getSite(siteId);
	if (!registered) throw new Error(`Site "${siteId}" not registered`);
	const site = registered.provider;
	if (!site) throw new Error(`Site "${siteId}" not installed`);
	if (!site.getQrcode) throw new Error(`Site "${siteId}" does not support QR login`);

	// A fresh login attempt must not inherit stale session state.
	await removeBrowserContext(`${siteId}/${taskId}`).catch(() => { });

	const ctx = createProviderContext(taskId, cfg, siteId);
	const result = await site.getQrcode(ctx);
	if (!result.success) throw new Error(result.message);
	return { image: result.image };
}

/**
 * Cancel the QR login session for `taskId`. Tolerates providers without QR
 * support. When the task was never created (abandoned new-task dialog), the
 * session's browser state and storage are dropped so no login state leaks.
 */
async function cancelQrcode(siteId: string, taskId: string, cfg: TaskConfig): Promise<void> {
	const registered = getSite(siteId);
	const site = registered?.provider;
	if (site?.cancelQrcode) {
		const ctx = createProviderContext(taskId, cfg, siteId);
		await site.cancelQrcode(ctx);
	}
	await cleanupIfUncreated(siteId, taskId);
}

export { runTask, addTask, verifyTask, deleteTask, updateTaskConfig, getQrcode, cancelQrcode, applyLoginCookies, loginTask, cleanupIfUncreated, isRunning, getRunningCount, getTaskProgress };
