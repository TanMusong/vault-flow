import { config as loadEnv } from 'dotenv';
import path from 'path';
import fs from 'fs';
import type { Express } from 'express';
import express from 'express';
import type { Server } from 'http';
loadEnv({ path: path.join(__dirname, '..', '.env') });
import { isReady, getInitStatus, setSetupRequired } from './init-status';
import { resolvePaths, setActivePaths, setInstallRoot, setSuggestedDownloadDir } from './config';
import { configureAuth, authMiddleware, attachWebClient, getApiToken } from './http/auth';
import { listenOnSpec } from './http/listen';
import { errorMiddleware } from './http/errors';
import { registerStartupHook, triggerStartup, runStartupSequence, flushDatabase, shutdownTail } from './startup';
import { stopAll as stopScheduler } from './scheduler/scheduler';
import { metaRouter } from './api/meta.routes';
import { setupRouter } from './api/setup.routes';
import { tasksRouter } from './api/tasks.routes';
import { downloadsRouter } from './api/downloads.routes';
import { logsRouter } from './api/logs.routes';
import { statsRouter } from './api/stats.routes';
import { eventsRouter } from './api/events.routes';
import { providersRouter } from './api/providers.routes';
import { previewRouter } from './api/preview.routes';
import { verifyRouter } from './api/verify.routes';
import { environmentRouter } from './api/environment.routes';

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

let running: { close: () => Promise<void> } | null = null;
let crashHooksInstalled = false;

function buildApp(serveStatic: boolean, staticDir: string): Express {
	const app = express();
	app.use(express.json({ limit: '20mb' }));

	// Boot status endpoint — registered before the gate so it works from the very
	// first moment the web UI loads, even while the API is still initializing.
	app.get('/api/bootstrap/status', (_req, res) => {
		res.json(getInitStatus());
	});

	// Hold all other API traffic until initialization has finished. The setup
	// endpoints stay reachable so the first-run wizard can complete on a fresh
	// install, where the startup sequence is deliberately held back.
	app.use('/api', (req, res, next) => {
		if (isReady()) return next();
		// Mounted at /api, so req.path is the stripped suffix ('/setup', not '/api/setup').
		if (req.path === '/setup') return next();
		res.status(503).json({ message: 'initializing' });
	});

	// Restrict CORS: same-origin (SERVE_STATIC / Vite proxy) needs none; allow
	// only localhost origins (dev Vite proxying cross-port).
	const allowedOrigins = new Set([
		`http://localhost:${parseInt(process.env.WEB_PORT || '', 10) || 5000}`,
		`http://127.0.0.1:${parseInt(process.env.WEB_PORT || '', 10) || 5000}`,
		`http://localhost:${parseInt(process.env.SERVER_PORT || '', 10) || 3000}`,
		`http://127.0.0.1:${parseInt(process.env.SERVER_PORT || '', 10) || 3000}`,
	]);
	app.use((req, res, next) => {
		const origin = req.headers.origin;
		if (origin && allowedOrigins.has(origin)) {
			res.setHeader('Access-Control-Allow-Origin', origin);
			res.setHeader('Vary', 'Origin');
			res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
			res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Api-Key');
		}
		if (req.method === 'OPTIONS') {
			res.status(204).end();
			return;
		}
		next();
	});

	app.use(authMiddleware);

	if (serveStatic) {
		attachWebClient(app, staticDir);
	}

	app.use(metaRouter);
	app.use(setupRouter);
	app.use(tasksRouter);
	app.use(downloadsRouter);
	app.use(logsRouter);
	app.use(statsRouter);
	app.use(eventsRouter);
	app.use(providersRouter);
	app.use(previewRouter);
	app.use(verifyRouter);
	app.use(environmentRouter);

	// Error handler last — ApiError → { message } with status; anything else 500.
	app.use(errorMiddleware);
	return app;
}

/**
 * Boot the HTTP listener first and run heavy initialization in the background
 * (progress via /api/bootstrap/status). Callable standalone (Docker/dev) or
 * embedded in the Electron main process.
 */
export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
	if (running) throw new Error('server already started');
	configureAuth({ desktop: options.desktop });

	const desktopMode = options.desktop === true;
	const serveStatic = options.staticDir !== undefined || process.env.SERVE_STATIC === 'true' || desktopMode;
	const host = options.host
		|| (desktopMode ? '127.0.0.1' : serveStatic ? (process.env.WEB_HOST || '0.0.0.0') : (process.env.SERVER_HOST || '127.0.0.1'));
	const portSpec = options.port
		|| (desktopMode ? '' : String(serveStatic ? (parseInt(process.env.WEB_PORT || '', 10) || 5000) : (parseInt(process.env.SERVER_PORT || '', 10) || 3000)));
	// Desktop default: a safe random range, avoiding well-known service ports
	// and the 49152+ system ephemeral area.
	const effectivePortSpec = portSpec || '40000-40999';
	const staticDir = options.staticDir ?? path.join(__dirname, '..', '..', 'web', 'dist');

	if (options.installRoot) {
		setInstallRoot(options.installRoot);
	}
	if (options.suggestedDownloadDir) {
		setSuggestedDownloadDir(options.suggestedDownloadDir);
	}

	const app = buildApp(serveStatic, staticDir);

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
		void runStartupSequence();
	});

	const { server, port } = await listenOnSpec(app, effectivePortSpec, host);
	console.log(`Server running at http://${host}:${port}`);

	if (resolvedPaths) {
		triggerStartup();
	}

	// Synchronous logging: survives process.exit while stdout is a pipe.
	const syncLog = (line: string): void => {
		try { fs.writeSync(1, line + '\n'); } catch { /* stdout closed */ }
	};

	let closePromise: Promise<void> | null = null;
	const close = (): Promise<void> => {
		if (!closePromise) {
			closePromise = (async () => {
				// The database flush comes first — a torn write corrupts the
				// file, so nothing (not even http teardown) may delay it.
				stopScheduler();
				await flushDatabase();
				syncLog('[shutdown] database flushed and closed');
				// Force-drop lingering sockets (idle keep-alive/SSE) so the
				// close below cannot stall.
				try {
					(server as Server & { closeAllConnections?: () => void; closeIdleConnections?: () => void }).closeIdleConnections?.();
					(server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
				} catch { /* not available */ }
				await new Promise<void>((resolve) => server.close(() => resolve()));
				await shutdownTail();
				syncLog('[shutdown] cleanup finished');
			})().catch((err) => {
				syncLog(`[shutdown] cleanup failed: ${(err as Error).message || err}`);
			}).finally(() => {
				running = null;
			});
		}
		return closePromise;
	};
	running = { close };

	// Container stop sends SIGTERM to PID 1. The database flush is done inside
	// close() first thing after the scheduler stops (see shutdownTail); the
	// hard bound stays below the stop grace period (10s by default).
	const crashExit = (kind: string, err: unknown): void => {
		syncLog(`[shutdown] ${kind}: ${(err as Error)?.stack || err}`);
		const force = setTimeout(() => process.exit(1), 5000);
		void (async () => {
			try {
				stopScheduler();
				await flushDatabase();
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
			void close().finally(() => {
				clearTimeout(forceExit);
				// process.exit can drop pending stdout writes when stdout is a
				// pipe (container logging) — give them a beat to drain first.
				setTimeout(() => process.exit(0), 150);
			});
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
