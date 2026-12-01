import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'fs';
import path from 'path';
import { chromium } from 'playwright';
import { events } from '../events';

/**
 * Environment component (Playwright Chromium) detection and on-demand download
 * for the desktop app. Docker images download Chromium at build time, so this
 * service reports ready there and the web overlay never appears.
 *
 * The download goes through Playwright's own CLI (`cli.js install chromium
 * --no-shell`) so the unpack/verify logic stays Playwright's; progress is
 * parsed from its non-TTY output. On failure it retries once through the
 * npmmirror binary host. There is deliberately no executable-path override:
 * the app always uses Playwright's bundled Chromium (AGENTS.md §6).
 */

export type EnvironmentState = 'ready' | 'missing' | 'downloading' | 'failed';

export interface EnvironmentStatus {
	ready: boolean;
	state: EnvironmentState;
	percent?: number;
	message?: string;
}

const FALLBACK_DOWNLOAD_HOST = 'https://cdn.npmmirror.com/binaries/playwright';
/** Installer output carries ANSI styling codes; strip before parsing/display. */
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

let status: EnvironmentStatus = computeStatus();
let downloadChild: ChildProcess | null = null;

function computeStatus(): EnvironmentStatus {
	try {
		const executablePath = chromium.executablePath();
		if (executablePath && existsSync(executablePath)) {
			return { ready: true, state: 'ready' };
		}
		return { ready: false, state: 'missing' };
	} catch (err) {
		return { ready: false, state: 'missing', message: (err as Error).message };
	}
}

export function getEnvironmentStatus(): EnvironmentStatus {
	// While downloading, keep reporting the live progress status.
	if (status.state === 'downloading') return status;
	const fresh = computeStatus();
	if (fresh.ready || status.state !== 'failed') {
		status = fresh;
	}
	return status;
}

function update(next: EnvironmentStatus): void {
	status = next;
	events.emit('environment:progress', { ...next, timestamp: new Date().toISOString() });
}

/** Idempotent: a second call while downloading just returns the live status. */
export function startEnvironmentDownload(): EnvironmentStatus {
	if (status.state === 'downloading') return status;
	void runDownload();
	return status;
}

async function runDownload(): Promise<void> {
	update({ ready: false, state: 'downloading', percent: 0, message: '正在准备下载…' });
	// First attempt uses Playwright's default mirrors; on failure retry once via
	// the npmmirror binary host (mirrors the live-buddy D31 strategy).
	for (const downloadHost of [undefined, FALLBACK_DOWNLOAD_HOST]) {
		try {
			await runInstaller(downloadHost);
			const fresh = computeStatus();
			if (fresh.ready) {
				update(fresh);
				return;
			}
		} catch (err) {
			if (downloadHost === undefined) continue;
			update({ ready: false, state: 'failed', message: (err as Error).message });
			return;
		}
	}
	const fresh = computeStatus();
	update(fresh.ready ? fresh : { ready: false, state: 'failed', message: '下载完成但浏览器仍不可用' });
}

function runInstaller(downloadHost?: string): Promise<void> {
	return new Promise((resolve, reject) => {
		let cli: string;
		try {
			// The package `exports` map does not expose './cli', so resolve the
			// package root via package.json and join the known CLI entry.
			const pkg = require.resolve('playwright/package.json');
			cli = path.join(path.dirname(pkg), 'cli.js');
		} catch (err) {
			reject(err);
			return;
		}
		const env: NodeJS.ProcessEnv = { ...process.env };
		if (downloadHost) env.PLAYWRIGHT_DOWNLOAD_HOST = downloadHost;
		// Electron main is not a plain Node runtime: ELECTRON_RUN_AS_NODE makes
		// process.execPath behave like node, so desktop and standalone share this
		// exact code path without depending on a system Node install.
		env.ELECTRON_RUN_AS_NODE = '1';
		const child = spawn(process.execPath, [cli, 'install', 'chromium', '--no-shell'], {
			env,
			windowsHide: true,
		});
		downloadChild = child;

		let stderrTail = '';
		const onChunk = (raw: string) => {
			const text = raw.replace(ANSI_PATTERN, '');
			// Playwright reports download progress as "… | 45.7 MiB / 128 MiB (35%) …".
			const matches = text.match(/(\d+(?:\.\d+)?)%/g);
			if (matches) {
				const percent = Math.min(100, Math.round(parseFloat(matches[matches.length - 1])));
				update({ ready: false, state: 'downloading', percent, message: `正在下载浏览器组件 ${percent}%` });
			}
			stderrTail = (stderrTail + text).slice(-500);
		};
		child.stdout?.on('data', (d: Buffer) => onChunk(d.toString()));
		child.stderr?.on('data', (d: Buffer) => onChunk(d.toString()));

		child.on('error', (err) => {
			downloadChild = null;
			reject(err);
		});
		child.on('close', (code) => {
			downloadChild = null;
			if (code === 0) resolve();
			else reject(new Error(`浏览器下载失败 (exit ${code}): ${stderrTail.trim()}`));
		});
	});
}
