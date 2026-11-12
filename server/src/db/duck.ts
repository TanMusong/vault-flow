import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import type { DuckDBValue } from '@duckdb/node-api';

let instance: DuckDBInstance | null = null;
let conn: DuckDBConnection | null = null;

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

function normalizeParams(params: SqlParam[]): DuckDBValue[] {
	return params.map(toBindValue);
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

export function getConnection(): DuckDBConnection {
	if (!conn) throw new Error('DuckDB connection is not open');
	return conn;
}

export async function open(dbPath: string): Promise<void> {
	if (conn) return;
	instance = await DuckDBInstance.create(dbPath);
	conn = await instance.connect();
}

export function close(): void {
	conn?.closeSync();
	instance?.closeSync();
	conn = null;
	instance = null;
}

/** Run a statement (or a `;`-separated batch) and discard any result. */
export async function exec(sql: string): Promise<void> {
	await getConnection().run(sql);
}

/** Run a statement and report how many rows it changed. */
export async function run(sql: string, params: SqlParam[] = []): Promise<number> {
	const reader = await getConnection().runAndReadAll(sql, normalizeParams(params));
	return reader.rowsChanged;
}

/** Run a query and return every row as a plain object. */
export async function all<T = SqlRow>(sql: string, params: SqlParam[] = []): Promise<T[]> {
	const reader = await getConnection().runAndReadAll(sql, normalizeParams(params));
	return reader.getRowObjects().map(normalizeRow) as T[];
}

/** Run a query and return the first row, or undefined. */
export async function get<T = SqlRow>(sql: string, params: SqlParam[] = []): Promise<T | undefined> {
	const rows = await all<T>(sql, params);
	return rows[0];
}

/** Run a single-value aggregate query and return the number. */
export async function count(sql: string, params: SqlParam[] = []): Promise<number> {
	const row = await get<Record<string, unknown>>(sql, params);
	if (!row) return 0;
	const value = Object.values(row)[0];
	return typeof value === 'number' ? value : Number(value ?? 0);
}

/**
 * Serialize writes. DuckDB's node binding accepts concurrent calls on one
 * connection, but store operations do read-modify-write (stats counters),
 * so writes must not interleave.
 */
let writeChain: Promise<unknown> = Promise.resolve();

export function write<T>(fn: () => Promise<T>): Promise<T> {
	const result = writeChain.then(fn, fn);
	writeChain = result.then(
		() => undefined,
		() => undefined,
	);
	return result;
}

export async function drain(): Promise<void> {
	await writeChain;
}
