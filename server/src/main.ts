import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import path from 'path';
import fs from 'fs';
loadEnv({ path: path.join(__dirname, '..', '.env') });
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { AppModule } from './app.module';
import { isReady, getInitStatus, setSetupRequired } from './init-status';
import { stopAll as stopScheduler } from './scheduler/scheduler';
import { resolvePaths, setActivePaths, setInstallRoot, setSuggestedDownloadDir } from './config/paths';
import { configureAuth, authMiddleware, attachWebClient, getApiToken } from './http/auth';
import { listenOnSpec } from './http/listen';
import { registerStartupHook, triggerStartup, runStartupSequence, flushDatabase } from './startup';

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

let running: { app: NestExpressApplication; close: () => Promise<void> } | null = null;
let crashHooksInstalled = false;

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

	const app = await NestFactory.create<NestExpressApplication>(AppModule);
	// Signal handling is owned below (a shared idempotent close). Nest's
	// enableShutdownHooks would install a second SIGTERM handler racing us
	// into app.close() and can abort the shutdown hooks midway.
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
		attachWebClient(app, staticDir);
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

	// Synchronous logging: survives process.exit while stdout is a pipe.
	const syncLog = (line: string): void => {
		try { fs.writeSync(1, line + '\n'); } catch { /* stdout closed */ }
	};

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
	// A JS crash must not die mid-write the way an external kill would —
	// flush the database first, then exit non-zero.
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
			void (async () => {
				try {
					stopScheduler();
					await flushDatabase();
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
