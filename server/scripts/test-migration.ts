/**
 * End-to-end verification of the SQLite -> DuckDB upgrade path.
 * Run: npx tsx server/scripts/test-migration.ts
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { DatabaseSync } from 'node:sqlite';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-flow-migration-'));
process.env.DATA_DIR = TMP;

// Build a realistic legacy SQLite database BEFORE importing the store.
const legacyPath = path.join(TMP, 'vault-flow.db');
const sqlite = new DatabaseSync(legacyPath);
sqlite.exec(`
	CREATE TABLE tasks (
		id TEXT PRIMARY KEY, name TEXT, site TEXT, paused INTEGER, "interval" INTEGER,
		config TEXT, next_run TEXT, last_state INTEGER, run_state INTEGER, total_size INTEGER,
		cookies TEXT, download_path TEXT, proxy_host TEXT, user_id TEXT
	);
	CREATE TABLE downloads (
		id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, post_id TEXT, author TEXT,
		author_id TEXT, "desc" TEXT, state INTEGER, state_message TEXT,
		files_json TEXT, data_json TEXT, created_at TEXT
	);
	CREATE TABLE logs (
		id INTEGER PRIMARY KEY AUTOINCREMENT, level TEXT, time TEXT,
		task_id TEXT, message TEXT
	);
	CREATE TABLE stats (
		id INTEGER PRIMARY KEY CHECK (id = 1), completed_count INTEGER,
		total_size INTEGER, task_runs_success INTEGER, task_runs_failed INTEGER, updated_at TEXT
	);
`);
sqlite.prepare(`INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
	'task-1', 'Douyin Likes', 'douyin', 0, 1800,
	JSON.stringify({ cookie: 'abc' }), '2026-01-01T00:00:00.000Z', 1, 0, 5000,
	'legacy-cookie-value', '/custom/dl', 'proxy.example.com', 'user-42'
);
sqlite.prepare(`INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
	'task-2', 'X Bookmarks', 'x', 1, 3600,
	JSON.stringify({ token: 'xyz' }), null, 0, 0, 0,
	null, null, null, null
);
sqlite.prepare(`INSERT INTO downloads (task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
	.run('task-1', 'post-1', 'alice', 'a1', 'first post', 1, '', JSON.stringify([{ filename: 'a.mp4', fileSize: 100 }]), '{}', '2026-01-01 10:00:00');
sqlite.prepare(`INSERT INTO downloads (task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
	.run('task-1', 'post-2', 'bob', 'b1', 'second post', 3, '', '[]', '{}', '2026-01-01 11:00:00');
sqlite.prepare(`INSERT INTO downloads (task_id, post_id, author, author_id, "desc", state, state_message, files_json, data_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
	.run('task-2', 'post-9', 'carol', 'c1', 'x post', 2, 'failed', '[]', '{}', '2026-01-01 12:00:00');
sqlite.prepare(`INSERT INTO logs (level, time, task_id, message) VALUES (?,?,?,?)`).run('info', '2026-01-01 10:00:00', 'task-1', 'hello');
sqlite.prepare(`INSERT INTO logs (level, time, task_id, message) VALUES (?,?,?,?)`).run('error', '2026-01-01 10:05:00', '', 'system msg');
sqlite.prepare(`INSERT INTO stats VALUES (1, 7, 5000, 3, 1, '2026-01-01 10:00:00')`).run();
sqlite.close();

// Also simulate a leftover WAL sidecar.
fs.writeFileSync(legacyPath + '-wal', Buffer.alloc(64));

const failures: string[] = [];
function check(label: string, actual: unknown, expected: unknown) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (!ok) failures.push(`${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
}

async function main() {
	const store = await import('../src/db/store');
	const duck = await import('../src/db/duck');

	// ── 1. First boot: migration must run ─────────────────────────────
	await store.init();
	console.log('\n--- after first init ---');

	const tasks = await store.getTasks();
	check('tasks migrated (count)', tasks.length, 2);
	const t1 = await store.getTask('task-1');
	check('task-1 name', t1?.name, 'Douyin Likes');
	check('task-1 interval', t1?.interval, 1800);
	check('task-1 config.cookie', (t1?.config as any)?.cookie, 'abc');
	check('task-1 downloadCount', t1?.downloadCount, 2);
	check('task-1 totalSize', t1?.totalSize, 5000);
	check('task-1 legacy columns preserved', (t1?.config as any)?._legacy, {
		cookies: 'legacy-cookie-value',
		download_path: '/custom/dl',
		proxy_host: 'proxy.example.com',
		user_id: 'user-42',
	});

	const dl1 = await store.getDownloads('task-1');
	check('task-1 downloads total', dl1.total, 2);
	check('task-1 download[0] post_id', dl1.items[0].post_id, 'post-2');
	check('task-1 download[0] state', dl1.items[0].state, 3);
	check('task-1 download files parsed', dl1.items[1].files[0].filename, 'a.mp4');
	check('task-1 download desc', dl1.items[1].desc, 'first post');

	const logs = await store.getAllLogs(50);
	check('logs migrated', logs.total, 2);
	check('log taskName join', logs.items.find(l => l.message === 'hello')?.taskName, 'Douyin Likes');
	check('system log taskName', logs.items.find(l => l.message === 'system msg')?.taskName, '');

	const stats = await store.getAllTaskStats();
	check('stats totalCompleted', stats.totalCompleted, 7);
	check('stats totalSize', stats.totalSize, 5000);
	check('stats taskRunsSuccess', stats.taskRunsSuccess, 3);
	check('stats taskRunsFailed', stats.taskRunsFailed, 1);

	// Sync cache must reflect migrated rows without any await.
	check('sync hasPostDownload (post-1)', store.hasPostDownload('task-1', 'post-1'), true);
	check('sync hasSuccessfulDownload (post-1)', store.hasSuccessfulDownload('task-1', 'post-1'), true);
	check('sync hasPostDownload (post-2)', store.hasPostDownload('task-1', 'post-2'), true);
	check('sync hasSuccessfulDownload (post-2)', store.hasSuccessfulDownload('task-1', 'post-2'), false);
	check('sync hasSuccessfulDownload (post-9)', store.hasSuccessfulDownload('task-2', 'post-9'), false);
	check('sync hasPostDownload (missing)', store.hasPostDownload('task-1', 'nope'), false);

	// ── 2. Legacy file must be renamed, not deleted ───────────────────
	check('legacy db removed from original path', fs.existsSync(legacyPath), false);
	check('legacy wal removed from original path', fs.existsSync(legacyPath + '-wal'), false);
	const backups = fs.readdirSync(TMP).filter(f => /^vault-flow\.db\.migrated-/.test(f) && !f.endsWith('-wal') && !f.endsWith('-shm'));
	check('backup file created', backups.length, 1);

	// ── 3. New writes work and are visible to the sync index ──────────
	store.addDownload('task-2', { id: 'post-new', author: 'dave', authorId: 'd1', desc: 'n', state: 1, stateMessage: '', files: [{ filename: 'n.mp4', fileSize: 42 }], dataJson: {} });
	check('sync index sees addDownload immediately', store.hasSuccessfulDownload('task-2', 'post-new'), true);
	await duck.drain();
	const dl2 = await store.getDownloads('task-2');
	check('addDownload persisted', dl2.total, 2);
	check('addDownload stats updated', (await store.getAllTaskStats()).totalCompleted, 8);
	check('addDownload task total_size', (await store.getTask('task-2'))?.totalSize, 42);

	// ── 4. Second boot: migration must NOT re-run ─────────────────────
	await duck.close();
	await store.init();
	console.log('\n--- after second init ---');
	check('tasks not duplicated', (await store.getTasks()).length, 2);
	check('downloads not duplicated', (await store.getDownloads('task-1')).total, 2);
	check('backups not duplicated', fs.readdirSync(TMP).filter(f => /^vault-flow\.db\.migrated-/.test(f) && !f.endsWith('-wal') && !f.endsWith('-shm')).length, 1);
	check('post-new survives re-init', store.hasSuccessfulDownload('task-2', 'post-new'), true);

	// ── 5. fixStaleDownloading still works ────────────────────────────
	const fixed = await store.fixStaleDownloading('task-1');
	check('fixStaleDownloading counts state=3 rows', fixed, 1);

	await duck.close();

	console.log('\n=======================================');
	if (failures.length === 0) {
		console.log('ALL MIGRATION CHECKS PASSED');
	} else {
		console.log(`${failures.length} CHECK(S) FAILED:`);
		for (const f of failures) console.log('  - ' + f);
	}
	console.log('=======================================');
	fs.rmSync(TMP, { recursive: true, force: true });
	process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((err) => {
	console.error('TEST CRASHED:', err);
	fs.rmSync(TMP, { recursive: true, force: true });
	process.exit(1);
});
