import { requireActivePaths } from './paths';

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

interface GlobalConfig {
	port: number;
	downloadDir: string;
	dbPath: string;
	providerPath: string;
	maxRunningTasks: number;
}

function getGlobal(): GlobalConfig {
	return { port: config.port, downloadDir: config.downloadDir, dbPath: config.databaseDir, providerPath: config.providerDir, maxRunningTasks: config.maxRunningTasks };
}

export { config, getGlobal, GlobalConfig, getLocale, setLocale };
