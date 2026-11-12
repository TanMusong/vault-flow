import path from 'path';
import fs from 'fs';

/**
 * In-memory index from a media filename to the absolute path(s) it lives at.
 *
 * Download records only store a basename (see DownloadFile.filename), never the
 * on-disk path, and providers decide where to write files. Resolving a preview
 * therefore used to mean recursively scanning the whole download tree for every
 * request. This index turns that into a map lookup.
 *
 * A basename can legitimately appear under several download subdirectories, so
 * each filename maps to a list of candidate paths and the caller narrows the
 * choice with the record's author folder (`{author_id}_{author}`).
 */
export interface LookupHint {
	authorId?: string;
	author?: string;
}

export class FileIndex {
	/** basename -> absolute paths, in the order they were discovered */
	private readonly entries = new Map<string, string[]>();

	constructor(private readonly roots: string[]) {}

	/** Number of distinct filenames currently indexed. */
	get size(): number { return this.entries.size; }

	/** Walk every root and index all files. Safe to call more than once. */
	async build(): Promise<void> {
		for (const root of this.roots) {
			await this.walk(root);
		}
	}

	private async walk(dir: string): Promise<void> {
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(dir, { withFileTypes: true });
		} catch {
			return; // missing or unreadable root is not fatal
		}
		for (const entry of entries) {
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await this.walk(fullPath);
			} else if (entry.isFile()) {
				this.add(fullPath);
			}
		}
	}

	/** Register a single file path under its basename. */
	add(fullPath: string): void {
		const base = path.basename(fullPath);
		const list = this.entries.get(base);
		if (!list) {
			this.entries.set(base, [fullPath]);
		} else if (!list.includes(fullPath)) {
			list.push(fullPath);
		}
	}

	/**
	 * Resolve a filename to an existing absolute path.
	 *
	 * Prefers a candidate under the record's `{author_id}_{author}` folder when
	 * the basename is ambiguous. Every hit is validated against the filesystem
	 * so a deleted or moved file drops out of the index instead of being served.
	 */
	async lookup(filename: string, hint?: LookupHint): Promise<string | null> {
		const candidates = this.entries.get(filename);
		if (!candidates || candidates.length === 0) return null;

		const ordered = hint ? this.prefer(candidates, hint) : candidates;
		for (const candidate of ordered) {
			if (await this.exists(candidate)) return candidate;
			this.drop(filename, candidate);
		}
		return null;
	}

	/**
	 * Narrow candidates to the author's folder when possible. The default
	 * download template is `{type}/{user}/{author_id}_{author}`, so the parent
	 * directory name identifies the record the file belongs to.
	 */
	private prefer(candidates: string[], hint: LookupHint): string[] {
		if (!hint.authorId && !hint.author) return candidates;
		const folder = `${hint.authorId ?? ''}_${hint.author ?? ''}`;
		const matched = candidates.filter((p) => path.dirname(p).endsWith(folder));
		// Fall back to the full list when the folder cannot be matched, rather
		// than returning nothing and turning into a 404.
		return matched.length > 0 ? matched : candidates;
	}

	private async exists(fullPath: string): Promise<boolean> {
		try {
			return (await fs.promises.stat(fullPath)).isFile();
		} catch {
			return false;
		}
	}

	/** Remove a single stale candidate. */
	private drop(filename: string, fullPath: string): void {
		const list = this.entries.get(filename);
		if (!list) return;
		const next = list.filter((p) => p !== fullPath);
		if (next.length === 0) this.entries.delete(filename);
		else this.entries.set(filename, next);
	}

	/** Forget everything about a filename (used after an external deletion). */
	forget(filename: string): void {
		this.entries.delete(filename);
	}
}
