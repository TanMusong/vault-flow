import { beginStep, completeStep, markReady, markError, setSetupRequired } from './init-status';
import { init as initStore, getTasks, fixStaleDownloading, resetStaleRunStates, setCorruptionListener } from './db/store';
import { init as initRegistry } from './browser/registry';
import { shutdownBrowser } from './browser/context-manager';
import { startAll as startScheduler, stopAll as stopScheduler } from './scheduler/scheduler';
import { isSetupRequired, saveSetupPaths, setupFields, setActivePaths, type SetupInput } from './config';
import { persistApiToken } from './http/auth';
import * as duck from './db/duck';
import { versionCheck } from './provider/version-check.service';
import { coreVersionCheck } from './provider/core-version-check.service';
import { sweepInterrupted as sweepInterruptedInstalls } from './provider/install-state';
import { warmPreviewIndex } from './api/preview.routes';

// ─── First-run setup orchestration ──────────────────────────────────
//
// The startup sequence is held back until the user confirms the directory
// paths; POST /api/setup releases it via triggerStartup.

type StartupHook = () => void;

let startupHook: StartupHook | null = null;
let startupTriggered = false;

export function registerStartupHook(fn: StartupHook): void {
	startupHook = fn;
}

/** Runs the startup sequence once (boot or right after setup completes). */
export function triggerStartup(): void {
	if (startupTriggered) return;
	startupTriggered = true;
	startupHook?.();
}

export interface SetupState {
	required: boolean;
	fields: ReturnType<typeof setupFields>;
}

export function getSetupState(): SetupState {
	return { required: isSetupRequired(), fields: setupFields() };
}

/** Validate + persist the wizard input, then release the startup sequence. */
export function applySetup(input: SetupInput): void {
	if (!isSetupRequired()) {
		throw new Error('setup already completed');
	}
	const paths = saveSetupPaths(input);
	setActivePaths(paths);
	triggerStartup();
}

// ─── Startup sequence ──────────────────────────────────────────────

/**
 * Heavy initialization after the HTTP listener is up; each step is surfaced
 * to the boot screen in the web UI via /api/bootstrap/status.
 */
export async function runStartupSequence(): Promise<void> {
	try {
		persistApiToken();
		setSetupRequired(false);
		// Installs die with the process — drop leftover "installing" entries.
		sweepInterruptedInstalls();
		// Runtime corruption (torn blocks after an unclean shutdown) makes every
		// store write fail — stop the scheduler instead of queueing endless
		// broken download work, and surface the state as an init error.
		setCorruptionListener((message) => {
			stopScheduler();
			markError(`数据库文件损坏，已停止任务调度。请按启动日志中的指引恢复数据文件。(${message})`);
			console.error('[store] Database corruption detected at runtime — scheduler stopped');
		});
		beginStep('database');
		await initStore();
		const tasks = await getTasks();
		for (const t of tasks) {
			const fixed = await fixStaleDownloading(t.id);
			if (fixed > 0) console.log(`[startup] Fixed ${fixed} stale downloading record(s) for task "${t.name}"`);
		}
		const staleCount = await resetStaleRunStates();
		if (staleCount > 0) console.log(`[startup] Reset ${staleCount} task(s) stuck in running state`);
		completeStep('database');

		beginStep('providers');
		initRegistry();
		completeStep('providers');

		beginStep('scheduler');
		await startScheduler();
		completeStep('scheduler');

		markReady();
		console.log('[startup] Initialization complete');

		// Post-ready housekeeping — never blocks or fails startup.
		warmPreviewIndex();
		void versionCheck.checkAllProviders();
		void coreVersionCheck.check().catch(() => {});
	} catch (err) {
		markError((err as Error).message);
		console.error('[startup] Initialization failed:', err);
	}
}

/** Flush queued writes and close DuckDB — see the shutdown path in main. */
export async function flushDatabase(): Promise<void> {
	await duck.drain().catch(() => {});
	duck.closeAll();
}

/** Persist browser login state and close the Playwright browser (best-effort). */
export async function shutdownTail(): Promise<void> {
	const SHUTDOWN_STEP_TIMEOUT_MS = 5000;
	await Promise.race([
		shutdownBrowser().catch(() => {}),
		new Promise<undefined>((resolve) => setTimeout(resolve, SHUTDOWN_STEP_TIMEOUT_MS)),
	]);
}
