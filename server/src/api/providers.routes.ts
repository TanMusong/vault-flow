import { Router } from 'express';
import multer from 'multer';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import extract from 'extract-zip';
import type { Response } from 'express';
import { config, getLocale, setLocale } from '../config';
import * as registry from '../browser/registry';
import { versionCheck } from '../provider/version-check.service';
import * as store from '../db/store';
import { events } from '../events';
import * as installState from '../provider/install-state';
import { asyncRoute, ApiError } from '../http/errors';

const logger = { log: console.log, error: console.error, warn: console.warn };
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

export const providersRouter: Router = Router();

providersRouter.get('/api/providers', asyncRoute(async () => {
	const providers = registry.getAllSites();
	const updates = versionCheck.getUpdates();
	return providers.map(p => ({
		...p,
		update: updates.find(u => u.id === p.id) || null,
		// Persistent install/update state so a page refresh mid-install can
		// restore the progress display instead of resetting it.
		install: installState.getInstallState(p.id),
	}));
}));

providersRouter.get('/api/providers/:id/icon', (req, res: Response) => {
	const iconPath = registry.getProviderIconPath(req.params.id);
	if (!iconPath) {
		throw new ApiError(404, `Provider icon not found: ${req.params.id}`);
	}
	const ext = path.extname(iconPath).toLowerCase();
	const contentTypes: Record<string, string> = {
		'.webp': 'image/webp',
		'.png': 'image/png',
		'.jpg': 'image/jpeg',
		'.jpeg': 'image/jpeg',
		'.svg': 'image/svg+xml',
		'.ico': 'image/x-icon',
	};
	res.setHeader('Content-Type', contentTypes[ext] || 'application/octet-stream');
	res.setHeader('Cache-Control', 'public, max-age=86400');
	fs.createReadStream(iconPath).on('error', () => res.destroy()).pipe(res);
});

providersRouter.get('/api/providers/:id/tasks', asyncRoute(async (req) => {
	const tasks = (await store.getTasks()).filter((t: { site: string }) => t.site === req.params.id);
	return { count: tasks.length, tasks: tasks.map(t => ({ id: t.id, name: t.name })) };
}));

providersRouter.get('/api/providers/updates', asyncRoute(async () => versionCheck.getUpdates()));

providersRouter.post('/api/providers/check-updates', asyncRoute(async () => {
	await versionCheck.checkAllProviders();
	return { success: true, updates: versionCheck.getUpdates() };
}));

/**
 * Install a provider from a local zip upload.
 */
providersRouter.post('/api/providers/install', upload.single('file'), asyncRoute(async (req) => {
	const file = req.file;
	if (!file) throw new ApiError(400, 'No file uploaded');
	if (!file.originalname.endsWith('.zip')) throw new ApiError(400, 'File must be a .zip');
	await installFromZipBuffer(file.buffer);
	store.addSystemLog('info', 'Provider installed from zip upload');
	return { success: true };
}));

/**
 * Install a provider from built-in registry.
 * Fetches version info and downloads zip via server.
 */
providersRouter.post('/api/providers/:id/install', asyncRoute(async (req) => {
	const id = req.params.id;
	const registered = registry.getSite(id);
	if (!registered) {
		throw new ApiError(404, `Provider not found: ${id}`);
	}
	if (registered.installed) {
		throw new ApiError(400, `Provider ${id} is already installed`);
	}
	const versionUrl = registered.manifest.version;
	if (!versionUrl) {
		throw new ApiError(400, 'No version URL configured for this provider');
	}

	// Persist the in-progress state BEFORE the slow network work: a page
	// refresh right after clicking install must still show the progress UI.
	installState.setInstallState(id, { phase: 'installing', progress: 0, startedAt: new Date().toISOString() });
	try {
		const versionInfo = await fetchVersionInfo(versionUrl);
		if (!versionInfo || !versionInfo.url) {
			throw new ApiError(400, 'Failed to fetch version info');
		}
		await downloadAndInstall(id, versionInfo.url, 'installing');
		store.addSystemLog('info', `Provider ${id} installed (v${versionInfo.version})`);
		return { success: true, provider: { id, name: registered.manifest.name, version: versionInfo.version } };
	} catch (err) {
		installState.clearInstallState(id);
		throw err;
	}
}));

/**
 * Update an installed provider.
 * Checks for updates, downloads new version, and replaces old files.
 */
providersRouter.post('/api/providers/:id/update', asyncRoute(async (req) => {
	const id = req.params.id;
	const updateInfo = versionCheck.getUpdate(id);
	if (!updateInfo) {
		throw new ApiError(400, 'No update available');
	}

	// Persist the in-progress state up front — same reason as installProvider.
	installState.setInstallState(id, { phase: 'updating', progress: 0, startedAt: new Date().toISOString() });
	try {
		await downloadAndInstall(id, updateInfo.updateUrl, 'updating');
	} catch (err) {
		installState.clearInstallState(id);
		throw err;
	}

	versionCheck.clearUpdate(id);
	store.addSystemLog('info', `Provider ${id} updated to v${updateInfo.latestVersion}`);
	return { success: true, provider: { id, version: updateInfo.latestVersion } };
}));

providersRouter.delete('/api/providers/:id', asyncRoute(async (req) => {
	const id = req.params.id;
	const registered = registry.getSite(id);
	if (!registered) {
		throw new ApiError(404, `Provider not found: ${id}`);
	}

	const tasks = (await store.getTasks()).filter((t: { site: string }) => t.site === id);
	if (tasks.length > 0) {
		throw new ApiError(400, `Cannot delete provider with ${tasks.length} associated task(s). Please delete the tasks first.`);
	}

	const providerDir = path.join(config.providerDir, id);
	if (fs.existsSync(providerDir)) {
		fs.rmSync(providerDir, { recursive: true, force: true });
	}

	registry.removeProvider(id);
	versionCheck.clearUpdate(id);
	store.addSystemLog('info', `Provider ${id} deleted`);
	return { success: true };
}));

// ─── install pipeline (shared by registry install / zip upload) ─────

async function fetchVersionInfo(versionUrl: string | string[]): Promise<{ id: string; version: string; url: string; changes: string[] } | null> {
	const urls = Array.isArray(versionUrl) ? versionUrl : [versionUrl];

	for (const url of urls) {
		try {
			const controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 10000);
			const response = await fetch(url, { signal: controller.signal });
			clearTimeout(timeout);

			if (!response.ok) continue;

			const data = await response.json() as { id?: string; version?: string; url?: string; changes?: string[] };
			if (data.id && data.version && data.url) {
				return { id: data.id, version: data.version, url: data.url, changes: data.changes || [] };
			}
		} catch (_e) {
			continue;
		}
	}
	return null;
}

async function downloadAndInstall(id: string, downloadUrl: string, phase: 'installing' | 'updating'): Promise<void> {
	const providerDir = path.join(config.providerDir, id);
	const tmpDir = path.join(os.tmpdir(), `vault-flow-install-${id}-${Date.now()}`);
	const MAX_ZIP_SIZE = 100 * 1024 * 1024; // 100 MB

	// Validate URL scheme
	let parsed: URL;
	try {
		parsed = new URL(downloadUrl);
	} catch {
		throw new ApiError(400, 'Invalid download URL');
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new ApiError(400, 'Download URL must be http(s)');
	}

	// Persistent so a page refresh mid-install restores the progress UI.
	installState.setInstallState(id, { phase, progress: 0, startedAt: new Date().toISOString() });
	try {
		if (!fs.existsSync(config.providerDir)) {
			fs.mkdirSync(config.providerDir, { recursive: true });
		}

		// Download zip with progress + timeout + size cap
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 30_000);
		let response: globalThis.Response;
		try {
			response = await fetch(downloadUrl, { signal: controller.signal });
		} finally {
			clearTimeout(timeout);
		}
		if (!response.ok) {
			throw new Error('Failed to download provider');
		}
		const totalBytes = Number(response.headers.get('content-length')) || 0;
		if (totalBytes > MAX_ZIP_SIZE) {
			throw new ApiError(400, `Provider zip too large (${totalBytes} bytes, max ${MAX_ZIP_SIZE})`);
		}
		const reader = response.body?.getReader();
		if (!reader) throw new Error('Failed to read response body');

		const chunks: Uint8Array[] = [];
		let receivedBytes = 0;

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			receivedBytes += value.length;
			if (receivedBytes > MAX_ZIP_SIZE) {
				throw new ApiError(400, 'Provider zip exceeds size limit');
			}
			chunks.push(value);
			if (totalBytes > 0) {
				const percent = Math.floor((receivedBytes / totalBytes) * 99);
				events.emit('provider:progress', { id, progress: percent });
				installState.updateInstallProgress(id, percent);
			}
		}

		const buffer = Buffer.concat(chunks.map(c => Buffer.from(c)));
		const zipPath = path.join(tmpDir, `${id}.zip`);
		fs.mkdirSync(tmpDir, { recursive: true });
		fs.writeFileSync(zipPath, buffer);

		// 100% - extracting
		events.emit('provider:progress', { id, progress: 100 });
		installState.updateInstallProgress(id, 100);

		// Extract zip
		await extract(zipPath, { dir: tmpDir });

		// Find provider directory in extracted contents
		const extractedItems = fs.readdirSync(tmpDir);
		let sourceDir = tmpDir;
		if (extractedItems.length === 1) {
			const singleItem = path.join(tmpDir, extractedItems[0]);
			if (fs.statSync(singleItem).isDirectory()) {
				sourceDir = singleItem;
			}
		}

		// Validate manifest
		const manifestPath = path.join(sourceDir, 'manifest.json');
		if (!fs.existsSync(manifestPath)) {
			throw new ApiError(400, 'manifest.json not found in zip');
		}

		const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
		if (!manifest.id || !manifest.name || !manifest.icon) {
			throw new ApiError(400, 'manifest.json missing required fields');
		}

		if (manifest.id !== id) {
			throw new ApiError(400, `Provider id mismatch: ${manifest.id} vs ${id}`);
		}

		await installExtractedProvider(id, sourceDir);
		logger.log(`Provider ${id} installed/updated successfully`);
	} catch (err) {
		if (err instanceof ApiError) throw err;
		throw new ApiError(500, `Installation failed: ${(err as Error).message}`);
	} finally {
		// Success or failure, the in-progress entry is over — the list's
		// `installed` flag is the persistent truth from here on.
		installState.clearInstallState(id);
		try {
			if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
		} catch (_e) { /* ignore */ }
	}
}

async function installExtractedProvider(id: string, sourceDir: string): Promise<void> {
	const providerDir = path.join(config.providerDir, id);
	const backupDir = providerDir + '.bak';
	if (fs.existsSync(backupDir)) {
		fs.rmSync(backupDir, { recursive: true, force: true });
	}
	if (fs.existsSync(providerDir)) {
		fs.renameSync(providerDir, backupDir);
	}
	try {
		fs.cpSync(sourceDir, providerDir, { recursive: true });
		await installProviderApi(providerDir);
		await registry.loadProvider(id);
		if (fs.existsSync(backupDir)) {
			fs.rmSync(backupDir, { recursive: true, force: true });
		}
	} catch (err) {
		if (fs.existsSync(providerDir)) {
			fs.rmSync(providerDir, { recursive: true, force: true });
		}
		if (fs.existsSync(backupDir)) {
			fs.renameSync(backupDir, providerDir);
		}
		throw err;
	}
}

async function installFromZipBuffer(buffer: Buffer): Promise<void> {
	const tmpDir = path.join(os.tmpdir(), `vault-flow-upload-${Date.now()}`);
	try {
		fs.mkdirSync(tmpDir, { recursive: true });
		const zipPath = path.join(tmpDir, 'provider.zip');
		fs.writeFileSync(zipPath, buffer);

		await extract(zipPath, { dir: tmpDir });

		// Find provider directory in extracted contents
		const extractedItems = fs.readdirSync(tmpDir).filter(f => f !== 'provider.zip');
		let sourceDir = tmpDir;
		if (extractedItems.length === 1) {
			const singleItem = path.join(tmpDir, extractedItems[0]);
			if (fs.statSync(singleItem).isDirectory()) {
				sourceDir = singleItem;
			}
		}

		// Validate manifest
		const manifestPath = path.join(sourceDir, 'manifest.json');
		if (!fs.existsSync(manifestPath)) {
			throw new ApiError(400, 'manifest.json not found in zip');
		}
		const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
		if (!manifest.id || !manifest.name || !manifest.icon) {
			throw new ApiError(400, 'manifest.json missing required fields');
		}

		await installExtractedProvider(manifest.id, sourceDir);
		logger.log(`Provider ${manifest.id} installed from zip upload`);
	} finally {
		try {
			if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
		} catch { /* ignore */ }
	}
}

async function installProviderApi(providerDir: string): Promise<void> {
	const packageJsonPath = path.join(providerDir, 'package.json');
	if (!fs.existsSync(packageJsonPath)) return;

	const { execSync } = require('child_process');
	try {
		execSync('npm install --production --no-bin-links --ignore-scripts', { cwd: providerDir, stdio: 'pipe' });
	} catch (e) {
		const err = e as { stderr?: Buffer; stdout?: Buffer; message: string };
		const stderr = err.stderr?.toString() || '';
		const stdout = err.stdout?.toString() || '';
		logger.error(`Failed to install dependencies for provider:\n${stderr || stdout || err.message}`);
	}
}
