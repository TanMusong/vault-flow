import os from 'os';
import path from 'path';
import fs from 'fs';

/**
 * First-run path setup (data / provider / download directories).
 *
 * Resolution priority per key: env var > config file > unset.
 * When any key is unset the app stays in "setup required" state: the web UI
 * shows the first-run wizard and the startup sequence is held back until the
 * user submits paths. There are deliberately no silent defaults for the
 * runtime — suggested values only prefill the wizard.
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
}

const CONFIG_ENV = 'VAULT_FLOW_CONFIG';

let activePaths: AppPaths | null = null;

function configFilePath(): string {
	const override = process.env[CONFIG_ENV]?.trim();
	if (override) return override;
	return path.join(os.homedir(), '.vault-flow', 'config.json');
}

function envPaths(): Partial<AppPaths> {
	const out: Partial<AppPaths> = {};
	if (process.env.DATA_DIR?.trim()) out.dataDir = process.env.DATA_DIR.trim();
	if (process.env.PROVIDER_DIR?.trim()) out.providerDir = process.env.PROVIDER_DIR.trim();
	if (process.env.DOWNLOAD_DIR?.trim()) out.downloadDir = process.env.DOWNLOAD_DIR.trim();
	return out;
}

function storedPaths(): Partial<AppPaths> {
	try {
		const raw = JSON.parse(fs.readFileSync(configFilePath(), 'utf-8'));
		const out: Partial<AppPaths> = {};
		for (const key of ['dataDir', 'providerDir', 'downloadDir'] as PathKey[]) {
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

/** Wizard prefill suggestions (never used silently at runtime) */
export function suggestedPaths(): AppPaths {
	if (inContainer()) {
		return { dataDir: '/app/data', providerDir: '/app/providers', downloadDir: '/app/downloads' };
	}
	const base = path.join(os.homedir(), 'vault-flow');
	return {
		dataDir: path.join(base, 'data'),
		providerDir: path.join(base, 'providers'),
		downloadDir: path.join(base, 'downloads'),
	};
}

/** Per-key env > stored; null when any key is missing (setup required). */
export function resolvePaths(): AppPaths | null {
	const env = envPaths();
	const stored = storedPaths();
	const result: AppPaths = {
		dataDir: env.dataDir ?? stored.dataDir ?? '',
		providerDir: env.providerDir ?? stored.providerDir ?? '',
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

/** Values for the first-run wizard: env (locked) > stored > suggested. */
export function setupFields(): Record<PathKey, PathField> {
	const env = envPaths();
	const stored = storedPaths();
	const suggested = suggestedPaths();
	const field = (key: PathKey): PathField => ({
		value: env[key] ?? stored[key] ?? suggested[key],
		fromEnv: Boolean(env[key]),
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
	const env = envPaths();
	const normalize = (raw: unknown, label: string, envValue?: string): string => {
		// Env-provided keys keep their value; the wizard shows them read-only.
		if (envValue) return envValue;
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
		dataDir: normalize(input.dataDir, 'dataDir', env.dataDir),
		providerDir: normalize(input.providerDir, 'providerDir', env.providerDir),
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
