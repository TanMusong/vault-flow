import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import fs from 'fs';
import path from 'path';
import { config } from '../config/manager';

/**
 * Owns the single Playwright browser process and the per-key BrowserContexts
 * handed out to providers. Context state (cookies, localStorage) is persisted
 * under DATA_DIR/browser-contexts so login state survives restarts.
 */

interface ManagedContext {
	context: BrowserContext;
	statePath: string;
}

const CONTEXT_VIEWPORT = { width: 1280, height: 800 };
// Regular Chrome UA — Playwright's default HeadlessChrome UA makes some sites
// (e.g. Douyin's passport login panel) degrade or not render at all.
const CONTEXT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const AUTOSAVE_INTERVAL_MS = 30_000;

let browser: Browser | null = null;
let launchPromise: Promise<Browser> | null = null;
let autosaveTimer: ReturnType<typeof setInterval> | null = null;
const contexts = new Map<string, ManagedContext>();
const pending = new Map<string, Promise<BrowserContext>>();

function stateDir(): string {
	return path.join(config.databaseDir, 'browser-contexts');
}

function statePath(key: string): string {
	const safe = key.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '') || 'default';
	return path.join(stateDir(), `${safe}.json`);
}

async function ensureBrowser(): Promise<Browser> {
	if (browser && browser.isConnected()) return browser;
	if (launchPromise) return launchPromise;

	launchPromise = (async () => {
		const instance = await chromium.launch({
			headless: true,
			// Playwright's bundled full Chromium (new headless). The headless-shell
			// distribution is intentionally not installed (see Dockerfile / desktop
			// environment download): sites behave better against real Chrome.
			channel: 'chromium',
			args: ['--no-sandbox', '--disable-setuid-sandbox'],
		});
		instance.on('disconnected', () => {
			// All contexts die with the browser; drop them so they get recreated.
			browser = null;
			contexts.clear();
		});
		browser = instance;
		if (!autosaveTimer) {
			autosaveTimer = setInterval(() => { void saveAll(); }, AUTOSAVE_INTERVAL_MS);
			autosaveTimer.unref?.();
		}
		console.log('[browser] Playwright browser launched');
		return instance;
	})();

	try {
		return await launchPromise;
	} finally {
		launchPromise = null;
	}
}

/**
 * Get (or create) the persistent BrowserContext for `key`.
 * The caller must only open/close pages — never close the context itself.
 */
async function getBrowserContext(key: string): Promise<BrowserContext> {
	const existing = contexts.get(key);
	if (existing) return existing.context;

	const inflight = pending.get(key);
	if (inflight) return inflight;

	const creating = (async () => {
		const instance = await ensureBrowser();
		const file = statePath(key);
		let context: BrowserContext | null = null;
		if (fs.existsSync(file)) {
			try {
				context = await instance.newContext({ viewport: CONTEXT_VIEWPORT, userAgent: CONTEXT_UA, storageState: file });
			} catch (err) {
				console.error(`[browser] invalid storage state for "${key}", recreating:`, (err as Error).message);
				try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
			}
		}
		if (!context) {
			context = await instance.newContext({ viewport: CONTEXT_VIEWPORT, userAgent: CONTEXT_UA });
		}
		contexts.set(key, { context, statePath: file });
		return context;
	})();

	pending.set(key, creating);
	try {
		return await creating;
	} finally {
		pending.delete(key);
	}
}

async function saveContext(key: string): Promise<void> {
	const entry = contexts.get(key);
	if (!entry) return;
	try {
		fs.mkdirSync(stateDir(), { recursive: true });
		await entry.context.storageState({ path: entry.statePath });
	} catch (err) {
		console.error(`[browser] failed to persist context "${key}":`, (err as Error).message);
	}
}

/** Persist every live context's storage state to disk. */
async function saveAll(): Promise<void> {
	for (const key of [...contexts.keys()]) {
		await saveContext(key);
	}
}

/** Close and forget the context for `key`, deleting its persisted state. */
async function removeBrowserContext(key: string): Promise<void> {
	const entry = contexts.get(key);
	if (entry) {
		contexts.delete(key);
		try { await entry.context.close(); } catch { /* ignore */ }
	}
	try { fs.rmSync(statePath(key), { force: true }); } catch { /* ignore */ }
}

/** Persist state, then close every context and the browser. */
async function shutdownBrowser(): Promise<void> {
	if (autosaveTimer) {
		clearInterval(autosaveTimer);
		autosaveTimer = null;
	}
	await saveAll().catch(() => { });
	for (const [key, entry] of [...contexts]) {
		contexts.delete(key);
		try { await entry.context.close(); } catch { /* ignore */ }
	}
	const instance = browser;
	browser = null;
	if (instance) {
		try { await instance.close(); } catch { /* ignore */ }
		console.log('[browser] Playwright browser closed');
	}
}

export { getBrowserContext, saveAll as saveBrowserStates, removeBrowserContext, shutdownBrowser };
