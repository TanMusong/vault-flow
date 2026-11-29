import { getSite } from './registry';
import { getBrowserContext, removeBrowserContext, saveBrowserStates } from './context-manager';
import * as store from '../db/store';
import type { TaskResult } from '../types';
import type { ProviderContext, TaskConfig, DownloadData, DownloadFile } from '@vault-flow/provider-api';
import { config } from '../config/manager';
import { getLocale } from '../config/manager';
import { events } from '../events';

const APP_VERSION = require('../../package.json').version;
import { providerStorage } from '../provider/provider-storage.service';
import fs from 'fs';
import path from 'path';
const runningTasks = new Set<string>();

function isRunning(taskId: string): boolean { return runningTasks.has(taskId); }
function getRunningCount(): number { return runningTasks.size; }

function createProviderContext(taskId: string, cfg: TaskConfig, site: string): ProviderContext {
	return {
		taskId,
		config: cfg,
		downloadDir: config.downloadDir,
		locale: getLocale(),
		version: APP_VERSION,
		// Key is prefixed with the site so different providers can never share a context.
		getBrowserContext: (key: string) => getBrowserContext(`${site}/${key}`),
		storage: {
			get: <T = unknown>(key: string) => providerStorage.get<T>(taskId, key),
			set: <T = unknown>(key: string, value: T) => providerStorage.set<T>(taskId, key, value),
			remove: (key: string) => providerStorage.remove(taskId, key),
			keys: () => providerStorage.keys(taskId),
			clear: () => providerStorage.clear(taskId),
		},
		addDownloadRecord: (data: DownloadData) => {
			store.addDownload(taskId, data);
			try { events.emitDownloadAdded(taskId, data); } catch { /* SSE serialization errors must not kill the task */ }
		},
		updateDownloadRecord: (postId: string, data: { state?: number; stateMessage?: string; files?: DownloadFile[] }) => {
			store.updateDownload(taskId, postId, data);
			try { events.emitDownloadProgress(taskId, postId, data.files || [], data.state); } catch { /* ignore */ }
		},
		emitDownloadProgress: (postId: string, files: DownloadFile[]) => {
			try { events.emitDownloadProgress(taskId, postId, files); } catch { /* ignore */ }
		},
		emitTaskProgress: (processed: number, total: number) => {
			try { events.emitTaskProgress(taskId, processed, total); } catch { /* ignore */ }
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
			writeFileSync: (p: string, data: string) => fs.writeFileSync(p, data, 'utf-8'),
		},
		path: {
			join: (...paths: string[]) => path.join(...paths),
		},
	};
}

async function runTask(taskId: string): Promise<TaskResult> {
	if (runningTasks.has(taskId)) throw new Error('error.task_running');
	// Reserve the slot synchronously before any await to prevent TOCTOU races.
	runningTasks.add(taskId);
	try {
		const task = await store.getTask(taskId);
		if (!task) throw new Error(`Task ${taskId} not found`);
		if (task.paused) throw new Error(`Task ${taskId} is paused`);
		const registered = getSite(task.site);
		if (!registered) throw new Error(`Site "${task.site}" not registered`);
		const site = registered.provider;
		if (!site) throw new Error(`Site "${task.site}" not installed`);

		await store.setTaskRunState(taskId, { nextRun: new Date().toISOString(), run_state: 1 });
		events.emitTaskStarted(taskId, task.name);

		try {
			const ctx = createProviderContext(taskId, task.config, task.site);
			const result = await site.executeTask(ctx);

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

export { runTask, addTask, deleteTask, updateTaskConfig, isRunning, getRunningCount };
