import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import type { DuckDBValue } from '@duckdb/node-api';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Three database files (blast-radius isolation — one corrupt file must not
 * take the others down):
 *   core      — tasks + stats (critical config, fail fast when corrupt)
 *   downloads — download history (rebuilt from disk if corrupt)
 *   logs      — log lines (disposable when corrupt)
 *
 * Every statement is serialized on one write chain; DuckDB's node binding
 * rejects a statement started while another is executing.
 */

export type DbName = 'core' | 'downloads' | 'logs';

const instances = new Map<DbName, DuckDBInstance>();
const conns = new Map<DbName, DuckDBConnection>();

export type SqlParam = string | number | bigint | boolean | null | undefined;
export type SqlRow = Record<string, unknown>;

/**
 * DuckDB returns INT64/BIGINT columns as bigint and INTEGER as number.
 * Collapse everything into plain JS numbers so the rest of the codebase can
 * treat values exactly like the previous better-sqlite3 rows.
 */
function normalizeValue(value: unknown): unknown {
	if (typeof value === 'bigint') {
		return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
			? Number(value)
			: value;
	}
	return value;
}

/**
 * Prepare one value for parameter binding.
 *
 * DuckDB's node binding infers INT32 for a plain JS integer, so anything above
 * 2^31-1 is silently wrapped modulo 2^32 — a multi-gigabyte counter would come
 * back negative. Integers are therefore handed over as `bigint`, which binds as
 * INT64. Values are only collapsed to `number` on the way *out*.
 */
function toBindValue(param: SqlParam): DuckDBValue {
	if (param === undefined || param === null) return null;
	if (typeof param === 'bigint') return param;
	if (typeof param === 'number' && Number.isSafeInteger(param)) return BigInt(param);
	return param as DuckDBValue;
}

function normalizeRow(row: Record<string, unknown>): SqlRow {
	const out: SqlRow = {};
	for (const [key, value] of Object.entries(row)) out[key] = normalizeValue(value);
	return out;
}

/**
 * Serialize every statement across all three files. `inWrite` lets operations
 * running inside `write()`'s serialized section (which perform their own
 * reads) execute directly instead of dead-locking on the queue.
 */
const inWrite = new AsyncLocalStorage<boolean>();
let writeChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
	if (inWrite.getStore()) return fn();
	const result = writeChain.then(fn, fn);
	writeChain = result.then(
		() => undefined,
		() => undefined,
	);
	return result;
}

export function write<T>(fn: () => Promise<T>): Promise<T> {
	return enqueue(() => inWrite.run(true, fn));
}

export async function drain(): Promise<void> {
	await writeChain;
}

function conn(name: DbName): DuckDBConnection {
	const c = conns.get(name);
	if (!c) throw new Error(`DuckDB connection "${name}" is not open`);
	return c;
}

/** Open (or replace) one database file. */
export async function openDatabase(name: DbName, dbPath: string): Promise<void> {
	if (conns.has(name)) return;
	const instance = await DuckDBInstance.create(dbPath);
	const c = await instance.connect();
	instances.set(name, instance);
	conns.set(name, c);
}

export interface DbHandle {
	exec(sql: string): Promise<void>;
	run(sql: string, params?: SqlParam[]): Promise<number>;
	all<T = SqlRow>(sql: string, params?: SqlParam[]): Promise<T[]>;
	get<T = SqlRow>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
	count(sql: string, params?: SqlParam[]): Promise<number>;
}

function makeHandle(name: DbName): DbHandle {
	return {
		async exec(sql: string): Promise<void> {
			await enqueue(() => conn(name).run(sql));
		},
		async run(sql: string, params: SqlParam[] = []): Promise<number> {
			return enqueue(async () => {
				const reader = await conn(name).runAndReadAll(sql, params.map(toBindValue));
				return reader.rowsChanged;
			});
		},
		async all<T = SqlRow>(sql: string, params: SqlParam[] = []): Promise<T[]> {
			return enqueue(async () => {
				const reader = await conn(name).runAndReadAll(sql, params.map(toBindValue));
				return reader.getRowObjects().map(normalizeRow) as T[];
			});
		},
		async get<T = SqlRow>(sql: string, params: SqlParam[] = []): Promise<T | undefined> {
			const rows = await this.all<T>(sql, params);
			return rows[0];
		},
		async count(sql: string, params: SqlParam[] = []): Promise<number> {
			const row = await this.get<Record<string, unknown>>(sql, params);
			if (!row) return 0;
			const value = Object.values(row)[0];
			return typeof value === 'number' ? value : Number(value ?? 0);
		},
	};
}

/** Per-file query handles — domain modules pick the right one. */
export const core = makeHandle('core');
export const downloads = makeHandle('downloads');
export const logs = makeHandle('logs');

export async function closeDatabase(name: DbName): Promise<void> {
	const c = conns.get(name);
	if (!c) return;
	try {
		c.closeSync();
		instances.get(name)?.closeSync();
	} catch (err) {
		console.error(`[duck] close ${name} failed:`, err);
	}
	conns.delete(name);
	instances.delete(name);
}

export async function closeAll(): Promise<void> {
	for (const name of [...conns.keys()]) {
		await closeDatabase(name);
	}
}
