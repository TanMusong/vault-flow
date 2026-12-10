import os from 'os';
import path from 'path';
import fs from 'fs';

/**
 * First-run path setup (data / provider / download directories).
 *
 * Desktop (install-root) mode: the app is a portable directory — data and
 * providers live next to the executable (`<installRoot>/data`, `<installRoot>/providers`)
 * and are not user-configurable; only the download directory is chosen in the
 * first-run wizard and persisted to `<installRoot>/data/config.json`.
 *
 * Standalone (Docker/dev server): resolution priority per key is
 * env var > `~/.vault-flow/config.json` > unset. When any key is unset the app
 * stays in "setup required" state: the web UI shows the first-run wizard and
 * the startup sequence is held back until the user submits paths. There are
 * deliberately no silent runtime defaults — suggested values only prefill the
 * wizard.
 */

export interface AppPaths {
	dataDir: string;
	providerDir: string;
	downloadDir: string;
}

export type PathKey = keyof AppPaths;

export interface PathField {
	value: string;
	/** True when the value comes from an env var and cannot be changed in the wizard */
	fromEnv: boolean;
	/** True when the value is derived from the install root (desktop) and fixed */
	fixed: boolean;
}

const CONFIG_ENV = 'VAULT_FLOW_CONFIG';

let activePaths: AppPaths | null = null;
let installRoot: string | null = null;

/** Desktop: bind paths to the portable app directory (see module doc). */
export function setInstallRoot(root: string): void {
	installRoot = root;
}

function configFilePath(): string {
	const override = process.env[CONFIG_ENV]?.trim();
	if (override) return override;
	if (installRoot) return path.join(installRoot, 'data', 'config.json');
	return path.join(os.homedir(), '.vault-flow', 'config.json');
}

function derivedPaths(): Partial<AppPaths> {
	if (!installRoot) return {};
	return {
		dataDir: path.join(installRoot, 'data'),
		providerDir: path.join(installRoot, 'providers'),
	};
}

function envPaths(): Partial<AppPaths> {
	const out: Partial<AppPaths> = {};
	// In desktop mode data/provider are pinned to the install root; only the
	// download directory honours env/config overrides.
	if (!installRoot && process.env.DATA_DIR?.trim()) out.dataDir = process.env.DATA_DIR.trim();
	if (!installRoot && process.env.PROVIDER_DIR?.trim()) out.providerDir = process.env.PROVIDER_DIR.trim();
	if (process.env.DOWNLOAD_DIR?.trim()) out.downloadDir = process.env.DOWNLOAD_DIR.trim();
	return out;
}

function storedPaths(): Partial<AppPaths> {
	try {
		const raw = JSON.parse(fs.readFileSync(configFilePath(), 'utf-8'));
		const out: Partial<AppPaths> = {};
		const keys: PathKey[] = installRoot ? ['downloadDir'] : ['dataDir', 'providerDir', 'downloadDir'];
		for (const key of keys) {
			if (typeof raw[key] === 'string' && raw[key].trim()) out[key] = raw[key].trim();
		}
		return out;
	} catch {
		return {};
	}
}

function inContainer(): boolean {
	return fs.existsSync('/.dockerenv');
}

/**
 * Suggested download directory override — the desktop shell passes the OS
 * "Downloads" folder (Electron's app.getPath('downloads'), which honours
 * Windows known folders, macOS and Linux XDG) so the wizard defaults to the
 * system download location.
 */
let suggestedDownloadDir: string | null = null;

export function setSuggestedDownloadDir(dir: string): void {
	suggestedDownloadDir = dir;
}

/** The OS user's Downloads folder (Windows / macOS / Linux). */
function systemDownloadDir(): string {
	return suggestedDownloadDir ?? path.join(os.homedir(), 'Downloads');
}

/** Wizard prefill suggestions (never used silently at runtime) */
export function suggestedPaths(): AppPaths {
	const derived = derivedPaths();
	if (derived.dataDir && derived.providerDir) {
		return {
			dataDir: derived.dataDir,
			providerDir: derived.providerDir,
			downloadDir: systemDownloadDir(),
		};
	}
	if (inContainer()) {
		return { dataDir: '/app/data', providerDir: '/app/providers', downloadDir: '/app/downloads' };
	}
	const base = path.join(os.homedir(), 'vault-flow');
	return {
		dataDir: path.join(base, 'data'),
		providerDir: path.join(base, 'providers'),
		downloadDir: systemDownloadDir(),
	};
}

/** Per-key env > derived/stored; null when any key is missing (setup required). */
export function resolvePaths(): AppPaths | null {
	const derived = derivedPaths();
	const env = envPaths();
	const stored = storedPaths();
	const result: AppPaths = {
		dataDir: derived.dataDir ?? env.dataDir ?? stored.dataDir ?? '',
		providerDir: derived.providerDir ?? env.providerDir ?? stored.providerDir ?? '',
		downloadDir: env.downloadDir ?? stored.downloadDir ?? '',
	};
	if (!result.dataDir || !result.providerDir || !result.downloadDir) return null;
	return result;
}

/** Paths the startup sequence runs with. Set at boot or after first-run setup. */
export function getActivePaths(): AppPaths | null {
	return activePaths;
}

export function setActivePaths(paths: AppPaths): void {
	activePaths = paths;
}

export function requireActivePaths(): AppPaths {
	if (!activePaths) {
		throw new Error('Paths are not configured yet (first-run setup pending)');
	}
	return activePaths;
}

export function isSetupRequired(): boolean {
	return resolvePaths() === null;
}

/** Values for the first-run wizard: fixed/env (locked) > stored > suggested. */
export function setupFields(): Record<PathKey, PathField> {
	const derived = derivedPaths();
	const env = envPaths();
	const stored = storedPaths();
	const suggested = suggestedPaths();
	const field = (key: PathKey): PathField => ({
		value: derived[key] ?? env[key] ?? stored[key] ?? suggested[key],
		fromEnv: Boolean(env[key]),
		fixed: Boolean(derived[key]),
	});
	return {
		dataDir: field('dataDir'),
		providerDir: field('providerDir'),
		downloadDir: field('downloadDir'),
	};
}

export interface SetupInput {
	dataDir: string;
	providerDir: string;
	downloadDir: string;
}

/** Validate, create directories and persist the config file. Throws on bad input. */
export function saveSetupPaths(input: SetupInput): AppPaths {
	const derived = derivedPaths();
	const env = envPaths();
	const normalize = (raw: unknown, label: string, lockedValue?: string): string => {
		// Fixed (install root) and env-provided keys keep their value; the
		// wizard shows them read-only.
		if (lockedValue) return lockedValue;
		if (typeof raw !== 'string' || !raw.trim()) {
			throw new Error(`${label}: path must not be empty`);
		}
		const value = raw.trim();
		if (!path.isAbsolute(value)) {
			throw new Error(`${label}: path must be absolute`);
		}
		return value;
	};
	const paths: AppPaths = {
		dataDir: normalize(input.dataDir, 'dataDir', derived.dataDir ?? env.dataDir),
		providerDir: normalize(input.providerDir, 'providerDir', derived.providerDir ?? env.providerDir),
		downloadDir: normalize(input.downloadDir, 'downloadDir', env.downloadDir),
	};
	for (const [label, dir] of Object.entries(paths) as [string, string][]) {
		try {
			fs.mkdirSync(dir, { recursive: true });
			fs.accessSync(dir, fs.constants.W_OK);
		} catch (err) {
			throw new Error(`${label}: cannot create or write "${dir}" (${(err as Error).message})`);
		}
	}
	const file = configFilePath();
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(paths, null, 2), 'utf-8');
	} catch (err) {
		throw new Error(`cannot write config file "${file}" (${(err as Error).message})`);
	}
	return paths;
}

// ─── Env-backed settings ─────────────────────────────────────────────

let currentLocale = 'zh-CN';

function getLocale(): string { return currentLocale; }
function setLocale(locale: string): void { currentLocale = locale; }

interface Config {
	readonly port: number;
	readonly downloadDir: string;
	readonly databaseDir: string;
	readonly providerDir: string;
	readonly maxRunningTasks: number;
	/** Global concurrent file downloads (files beyond this wait in queue) */
	readonly maxConcurrentDownloads: number;
}

// The three directories come from first-run setup (env > config file, see
// config/paths.ts) — no silent runtime defaults.
const config: Config = {
	get port(): number { return parseInt(process.env.SERVER_PORT || '', 10) || 3000; },
	get downloadDir(): string { return requireActivePaths().downloadDir; },
	get databaseDir(): string { return requireActivePaths().dataDir; },
	get providerDir(): string { return requireActivePaths().providerDir; },
	get maxRunningTasks(): number { return parseInt(process.env.MAX_RUNNING_TASKS || '', 10) || 2; },
	get maxConcurrentDownloads(): number { return parseInt(process.env.MAX_CONCURRENT_DOWNLOADS || '', 10) || 5; }
};

export { config, getLocale, setLocale };
