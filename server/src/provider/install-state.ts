import fs from 'fs';
import path from 'path';
import { config } from '../config/manager';

/**
 * Persistent provider install/update state.
 *
 * Installs run inside the HTTP request and keep going when the page is
 * refreshed — but the UI used to keep "installing + progress" in memory only,
 * so a refresh reset it. This module mirrors that state to a small JSON file
 * under DATA_DIR so the UI can restore it after a refresh (and across server
 * restarts, where interrupted entries are swept as failed).
 */

export interface ProviderInstallState {
	/** 'installing' = fresh install, 'updating' = in-place update */
	phase: 'installing' | 'updating';
	/** 0-100 */
	progress: number;
	startedAt: string;
}

const FILE_NAME = 'provider-install-state.json';

let cache: Record<string, ProviderInstallState> | null = null;

function stateFile(): string {
	return path.join(config.databaseDir, FILE_NAME);
}

function load(): Record<string, ProviderInstallState> {
	if (cache) return cache;
	try {
		const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf-8'));
		cache = raw && typeof raw === 'object' ? raw as Record<string, ProviderInstallState> : {};
	} catch {
		cache = {};
	}
	return cache;
}

function persist(): void {
	try {
		fs.mkdirSync(config.databaseDir, { recursive: true });
		fs.writeFileSync(stateFile(), JSON.stringify(load(), null, 2));
	} catch (err) {
		// Progress persistence must never break the install itself.
		console.error('[install-state] persist failed:', (err as Error).message);
	}
}

export function getInstallState(id: string): ProviderInstallState | null {
	return load()[id] ?? null;
}

export function getAllInstallStates(): Record<string, ProviderInstallState> {
	return { ...load() };
}

export function setInstallState(id: string, state: ProviderInstallState): void {
	load()[id] = state;
	persist();
}

export function updateInstallProgress(id: string, progress: number): void {
	const entry = load()[id];
	if (!entry || progress <= entry.progress) return; // monotonic, throttled writes
	entry.progress = Math.min(100, Math.max(0, Math.round(progress)));
	persist();
}

export function clearInstallState(id: string): void {
	if (!load()[id]) return;
	delete load()[id];
	persist();
}

/**
 * Drop entries left by a previous process — an install dies with the server,
 * so a leftover "installing" entry is by definition interrupted.
 */
export function sweepInterrupted(): void {
	const entries = Object.keys(load());
	if (entries.length === 0) return;
	console.warn(`[install-state] clearing interrupted installs: ${entries.join(', ')}`);
	cache = {};
	persist();
}
