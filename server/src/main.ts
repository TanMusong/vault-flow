import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
loadEnv({ path: path.join(__dirname, '..', '.env') });
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { AppModule } from './app.module';
import { beginStep, completeStep, markReady, markError, isReady, getInitStatus, setSetupRequired } from './init-status';
import { init as initStore, getTasks, fixStaleDownloading, resetStaleRunStates, setCorruptionListener } from './db/store';
import { init as initRegistry } from './browser/registry';
import { startAll as startScheduler, stopAll as stopScheduler } from './scheduler/scheduler';
import { resolvePaths, setActivePaths, getActivePaths, setInstallRoot, setSuggestedDownloadDir } from './config/paths';
import { registerStartupHook, triggerStartup } from './config/setup';
import * as duck from './db/duck';
import { VersionCheckService } from './provider/version-check.service';
import { CoreVersionCheckService } from './provider/core-version-check.service';
import { sweepInterrupted as sweepInterruptedInstalls } from './provider/install-state';

export interface StartServerOptions {
	/**
	 * Desktop (Electron) mode: the API is reachable only through the app window
	 * — a per-launch random token gates every request (no loopback bypass), the
	 * window exchanges `?token=` for an httpOnly cookie and any other client is
	 * rejected with 403.
	 */
	desktop?: boolean;
	/** Serve the built web UI from this directory (default: ../../web/dist). */
	staticDir?: string;
	/** Port spec: fixed (`3000`) or range (`40000-40999`, random pick + retry). */
	port?: string;
	/** Bind host. Defaults: desktop → 127.0.0.1, otherwise SERVER_HOST/WEB_HOST. */
	host?: string;
	/**
	 * Portable install root (desktop): data and provider directories are fixed
	 * to `<installRoot>/data` and `<installRoot>/providers`, only the download
	 * directory is asked in the first-run wizard (stored under
	 * `<installRoot>/data/config.json`).
	 */
	installRoot?: string;
	/** Wizard suggestion for the download directory (desktop passes the OS Downloads folder). */
	suggestedDownloadDir?: string;
}

export interface RunningServer {
	port: number;
	token: string;
	close(): Promise<void>;
}

let desktopMode = false;

/**
 * The API is only meant to be reached through the web UI, and that must not
 * cost the user any configuration: when API_TOKEN is not set, a per-install
 * secret is generated and persisted next to the database. The web UI receives
 * it as an httpOnly cookie on page load and every later API call carries it.
 *
 * Desktop mode generates a per-launch random token instead (never written to
 * disk) and gates every request with it. Resolution is lazy: before first-run
 * setup finishes the data directory is unknown, so a transient in-memory token
 * covers the wizard session and is persisted to DATA_DIR/.api-token once the
 * startup sequence runs (non-desktop only).
 */
let apiToken: string | null = null;

function getApiToken(): string {
	if (apiToken) return apiToken;
	if (process.env.API_TOKEN) {
		apiToken = process.env.API_TOKEN;
		return apiToken;
	}
	const paths = getActivePaths();
	if (paths && !desktopMode) {
		try {
			const existing = fs.readFileSync(path.join(paths.dataDir, '.api-token'), 'utf-8').trim();
			if (existing) {
				apiToken = existing;
				return apiToken;
			}
		} catch { /* first start: no token yet */ }
	}
	apiToken = crypto.randomBytes(32).toString('hex');
	return apiToken;
}

function persistApiToken(): void {
	if (desktopMode || process.env.API_TOKEN) return;
	const paths = getActivePaths();
	if (!paths) return;
	const file = path.join(paths.dataDir, '.api-token');
	try {
		const existing = fs.readFileSync(file, 'utf-8').trim();
		if (existing) {
			apiToken = existing;
			return;
		}
	} catch { /* no stored token yet */ }
	try {
		fs.mkdirSync(paths.dataDir, { recursive: true });
		fs.writeFileSync(file, getApiToken(), { encoding: 'utf-8', mode: 0o600 });
	} catch (err) {
		console.error('[auth] Failed to persist API token:', (err as Error).message);
	}
}

function readCookieToken(req: Request): string {
	return (req.headers.cookie || '')
		.split(';')
		.map((c) => c.trim())
		.find((c) => c.startsWith('vf_api_key='))
		?.slice('vf_api_key='.length) || '';
}

function requestHasValidToken(req: Request): boolean {
	const headerKey = (req.headers['x-api-key'] as string) || '';
	const bearerKey = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
	const queryKey = (req.query.api_key as string) || '';
	const cookieKey = readCookieToken(req);
	// Any matching credential passes; the web UI uses the httpOnly cookie seeded
	// on page load. One stale/wrong channel must not shadow a valid one.
	const token = getApiToken();
	return headerKey === token || bearerKey === token || queryKey === token || cookieKey === token;
}

function isLoopback(ip: string): boolean {
	return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function authMiddleware(req: Request, res: Response, next: NextFunction): void {
	if (!req.path.startsWith('/api')) return next();
	if (requestHasValidToken(req)) return next();
	// Desktop mode: the token is the only key — direct browser access is
	// rejected even from loopback (the window carries the cookie).
	if (desktopMode) {
		res.status(403).json({ message: 'Forbidden' });
		return;
	}
	// Local processes (healthchecks, tools on the server host) need no token.
	const ip = req.ip || req.socket.remoteAddress || '';
	if (isLoopback(ip)) {
		return next();
	}
	res.status(401).json({ message: 'Unauthorized' });
}

/** Fixed port or `lo-hi` range (random pick per attempt). */
function parsePortSpec(spec: string): { fixed?: number; lo: number; hi: number } {
	const range = /^(\d+)\s*-\s*(\d+)$/.exec(spec.trim());
	if (range) {
		const lo = Number(range[1]);
		const hi = Number(range[2]);
		if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi > 65535 || lo > hi) {
			throw new Error(`端口区间非法: ${spec}`);
		}
		return { lo, hi };
	}
	const port = Number(spec);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`端口配置非法: ${spec}`);
	}
	return { fixed: port, lo: port, hi: port };
}

async function listenOnSpec(app: NestExpressApplication, spec: string, host: string): Promise<number> {
	const { fixed, lo, hi } = parsePortSpec(spec);
	const attempts = fixed ? 1 : 20;
	let lastError: unknown;
	for (let i = 0; i < attempts; i++) {
		const port = fixed ?? (lo + Math.floor(Math.random() * (hi - lo + 1)));
		try {
			await app.listen(port, host);
			return port;
		} catch (err) {
			lastError = err;
			if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || fixed) {
				throw err;
			}
		}
	}
	throw lastError;
}

/**
 * Startup sequence that used to block `listen()` via onModuleInit hooks.
 * Each step is surfaced to the boot screen in the web UI.
 */
async function runStartupSequence(app: NestExpressApplication): Promise<void> {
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
		app.get(VersionCheckService).checkAllProviders();
		void app.get(CoreVersionCheckService).check().catch(() => {});
	} catch (err) {
		markError((err as Error).message);
		console.error('[startup] Initialization failed:', err);
	}
}

let running: { app: NestExpressApplication; close: () => Promise<void> } | null = null;
let crashHooksInstalled = false;

/**
 * Boot the HTTP listener first and run heavy initialization in the background
 * (progress via /api/bootstrap/status). Callable standalone (Docker/dev) or
 * embedded in the Electron main process.
 */
export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
	if (running) throw new Error('server already started');
	desktopMode = options.desktop === true;

	const serveStatic = options.staticDir !== undefined || process.env.SERVE_STATIC === 'true' || desktopMode;
	const host = options.host
		|| (desktopMode ? '127.0.0.1' : serveStatic ? (process.env.WEB_HOST || '0.0.0.0') : (process.env.SERVER_HOST || '127.0.0.1'));
	const portSpec = options.port
		|| (desktopMode ? '' : String(serveStatic ? (parseInt(process.env.WEB_PORT || '', 10) || 5000) : (parseInt(process.env.SERVER_PORT || '', 10) || 3000)));
	// Desktop default: a safe random range, avoiding well-known service ports
	// and the 49152+ system ephemeral area.
	const effectivePortSpec = portSpec || '40000-40999';
	const staticDir = options.staticDir ?? path.join(__dirname, '..', '..', 'web', 'dist');

	const app = await NestFactory.create<NestExpressApplication>(AppModule);
	// Signal handling is owned by startServer() below (a shared idempotent
	// close). Nest's enableShutdownHooks would install a second SIGTERM handler
	// racing us into app.close() and can abort the shutdown hooks midway.
	const expressApp = app.getHttpAdapter().getInstance();

	if (options.installRoot) {
		setInstallRoot(options.installRoot);
	}
	if (options.suggestedDownloadDir) {
		setSuggestedDownloadDir(options.suggestedDownloadDir);
	}

	// Boot status endpoint — registered before the gate so it works from the very
	// first moment the web UI loads, even while the API is still initializing.
	expressApp.get('/api/bootstrap/status', (_req: Request, res: Response) => {
		res.json(getInitStatus());
	});

	// Hold all other API traffic until initialization has finished. The setup
	// endpoints stay reachable so the first-run wizard can complete on a fresh
	// install, where the startup sequence is deliberately held back.
	expressApp.use('/api', (req: Request, res: Response, next: NextFunction) => {
		if (isReady()) return next();
		// Mounted at /api, so req.path is the stripped suffix ('/setup', not '/api/setup').
		if (req.path === '/setup') return next();
		res.status(503).json({ message: 'initializing' });
	});

	// Restrict CORS: same-origin (SERVE_STATIC / Vite proxy) needs none; allow only localhost origins.
	app.enableCors({
		origin: [
			`http://localhost:${parseInt(process.env.WEB_PORT || '', 10) || 5000}`,
			`http://127.0.0.1:${parseInt(process.env.WEB_PORT || '', 10) || 5000}`,
			`http://localhost:${parseInt(process.env.SERVER_PORT || '', 10) || 3000}`,
			`http://127.0.0.1:${parseInt(process.env.SERVER_PORT || '', 10) || 3000}`,
		],
	});
	app.use(authMiddleware);

	if (serveStatic) {
		// index: false so document routes fall through to the catch-all below,
		// which is what issues the auth cookie (serve-static would otherwise
		// answer "/" with index.html and skip it).
		app.useStaticAssets(staticDir, { index: false });
		if (desktopMode) {
			// Strict mode: the app window exchanges ?token= for the cookie and is
			// redirected to a clean URL; everything else is rejected up front.
			app.use((req: Request, res: Response, next: NextFunction) => {
				if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
				const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
				if (queryToken && queryToken === getApiToken()) {
					res.cookie('vf_api_key', queryToken, { httpOnly: true, sameSite: 'strict', path: '/' });
					res.redirect(302, req.path);
					return;
				}
				if (readCookieToken(req) === getApiToken()) {
					res.sendFile(path.join(staticDir, 'index.html'));
					return;
				}
				res.status(403).send('Forbidden');
			});
		} else {
			app.use((req: Request, res: Response, next: NextFunction) => {
				if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
				// Set auth cookie so <img>/<video>/EventSource (which cannot set headers) pass auth.
				res.cookie('vf_api_key', getApiToken(), { httpOnly: true, sameSite: 'strict', path: '/' });
				res.sendFile(path.join(staticDir, 'index.html'));
			});
		}
	}

	// First-run path setup: when the three directories are not configured yet
	// (env or config file), hold the startup sequence back until the wizard in
	// the web UI submits them (POST /api/setup releases it via the hook below).
	const resolvedPaths = resolvePaths();
	if (resolvedPaths) {
		setActivePaths(resolvedPaths);
	} else {
		setSetupRequired(true);
	}
	registerStartupHook(() => {
		void runStartupSequence(app);
	});

	const port = await listenOnSpec(app, effectivePortSpec, host);
	console.log(`Server running at http://${host}:${port}`);

	if (resolvedPaths) {
		triggerStartup();
	}

	let closePromise: Promise<void> | null = null;
	const close = (): Promise<void> => {
		if (!closePromise) {
			syncLog('[shutdown] app.close() starting');
			// Nest 11 closes the HTTP server in dispose() BEFORE the shutdown
			// hooks, and server.close() can stall on lingering sockets (idle
			// keep-alive/SSE). Force-drop them so close() can finish.
			try {
				const httpServer = app.getHttpServer() as { closeIdleConnections?: () => void; closeAllConnections?: () => void };
				httpServer.closeIdleConnections?.();
				httpServer.closeAllConnections?.();
			} catch { /* adapter without a server */ }
			closePromise = app.close()
				.then(() => {
					syncLog('[shutdown] app.close() resolved');
				})
				.catch((err) => {
					syncLog(`[shutdown] app.close() failed: ${(err as Error).message || err}`);
				})
				.finally(() => {
					running = null;
				});
		}
		return closePromise;
	};
	running = { app, close };

	// Container stop sends SIGTERM to PID 1. The database flush is done HERE,
	// first and synchronously-logged: app.close() may stall draining keep-alive
	// or SSE connections and must never delay the DuckDB close past the kill
	// deadline (a torn write corrupts the file). The hard bound stays below
	// the stop grace period (10s by default).
	const syncLog = (line: string): void => {
		try { fs.writeSync(1, line + '\n'); } catch { /* stdout closed */ }
	};
	// A JS crash must not die mid-write the way an external kill would —
	// flush the database first, then exit non-zero.
	const crashExit = (kind: string, err: unknown): void => {
		syncLog(`[shutdown] ${kind}: ${(err as Error)?.stack || err}`);
		const force = setTimeout(() => process.exit(1), 5000);
		void (async () => {
			try {
				stopScheduler();
				await Promise.race([duck.drain(), new Promise((r) => setTimeout(r, 3000))]);
				duck.close();
				syncLog('[shutdown] database flushed and closed');
			} catch { /* best-effort */ }
			finally {
				clearTimeout(force);
				setTimeout(() => process.exit(1), 150);
			}
		})();
	};
	if (!crashHooksInstalled) {
		crashHooksInstalled = true;
		process.on('uncaughtException', (err) => crashExit('uncaughtException', err));
		process.on('unhandledRejection', (err) => crashExit('unhandledRejection', err));
	}

	for (const signal of ['SIGTERM', 'SIGINT'] as const) {
		process.once(signal, () => {
			syncLog(`[shutdown] ${signal} received`);
			const forceExit = setTimeout(() => process.exit(0), 8000);
			void (async () => {
				try {
					stopScheduler();
					await Promise.race([duck.drain(), new Promise((r) => setTimeout(r, 5000))]);
					duck.close();
					syncLog('[shutdown] database flushed and closed');
					// Best-effort tail (module + browser teardown): bounded so a
					// short container stop grace still gets a clean exit.
					await Promise.race([stopServer(), new Promise((r) => setTimeout(r, 2000))]);
					syncLog('[shutdown] cleanup finished');
				} catch (err) {
					syncLog(`[shutdown] cleanup failed: ${(err as Error).message || err}`);
				} finally {
					clearTimeout(forceExit);
					// process.exit can drop pending stdout writes when stdout is a
					// pipe (container logging) — give them a beat to drain first.
					setTimeout(() => process.exit(0), 150);
				}
			})();
		});
	}

	return { port, token: getApiToken(), close };
}

export async function stopServer(): Promise<void> {
	if (running) await running.close();
}

if (require.main === module) {
	startServer().catch((err) => {
		console.error('[startup] Failed to start server:', err);
		process.exit(1);
	});
}
