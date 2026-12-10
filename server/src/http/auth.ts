import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { getActivePaths } from '../config/paths';

/**
 * API token + request auth.
 *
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
let desktopMode = false;
let apiToken: string | null = null;

/** Called from startServer before any request is served. */
export function configureAuth(opts: { desktop?: boolean }): void {
	desktopMode = opts.desktop === true;
}

export function getApiToken(): string {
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

export function persistApiToken(): void {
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

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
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

/**
 * Static web client + token handling.
 *
 * Transparent mode (Docker/standalone): every page load seeds the auth cookie.
 * Desktop mode: the app window exchanges `?token=` for the cookie and is
 * redirected to a clean URL; any other client gets 403.
 */
export function attachWebClient(app: NestExpressApplication, staticDir: string): void {
	// index: false so document routes fall through to the catch-all below,
	// which is what issues the auth cookie (serve-static would otherwise
	// answer "/" with index.html and skip it).
	app.useStaticAssets(staticDir, { index: false });
	app.use((req: Request, res: Response, next: NextFunction) => {
		if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
		if (desktopMode) {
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
			return;
		}
		// Set auth cookie so <img>/<video>/EventSource (which cannot set headers) pass auth.
		res.cookie('vf_api_key', getApiToken(), { httpOnly: true, sameSite: 'strict', path: '/' });
		res.sendFile(path.join(staticDir, 'index.html'));
	});
}
