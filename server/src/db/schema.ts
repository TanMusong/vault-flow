// ─── Schema ─────────────────────────────────────────────────────────
//
// `interval` and `desc` are reserved words in DuckDB, so they are always
// quoted. Timestamps stay TEXT in the `YYYY-MM-DD HH:MM:SS` shape SQLite's
// `datetime('now')` produced, so pagination keeps working on import.

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	site TEXT NOT NULL,
	paused INTEGER DEFAULT 0,
	"interval" INTEGER DEFAULT 1800,
	config TEXT DEFAULT '{}',
	next_run TEXT,
	last_state INTEGER DEFAULT 0,
	run_state INTEGER DEFAULT 0,
	total_size BIGINT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS downloads (
	id BIGINT,
	task_id TEXT NOT NULL,
	post_id TEXT,
	author TEXT,
	author_id TEXT,
	"desc" TEXT,
	state INTEGER DEFAULT 0,
	state_message TEXT DEFAULT '',
	files_json TEXT DEFAULT '[]',
	data_json TEXT DEFAULT '{}',
	created_at TEXT DEFAULT strftime(now(), '%Y-%m-%d %H:%M:%S')
);

CREATE INDEX IF NOT EXISTS idx_downloads_task_id ON downloads(task_id);
CREATE INDEX IF NOT EXISTS idx_downloads_state ON downloads(state);
CREATE INDEX IF NOT EXISTS idx_downloads_created_at ON downloads(created_at);

CREATE TABLE IF NOT EXISTS logs (
	id BIGINT,
	level TEXT NOT NULL DEFAULT 'error',
	time TEXT DEFAULT strftime(now(), '%Y-%m-%d %H:%M:%S'),
	task_id TEXT DEFAULT '',
	message TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stats (
	id INTEGER PRIMARY KEY,
	completed_count BIGINT DEFAULT 0,
	total_size BIGINT DEFAULT 0,
	task_runs_success BIGINT DEFAULT 0,
	task_runs_failed BIGINT DEFAULT 0,
	updated_at TEXT DEFAULT strftime(now(), '%Y-%m-%d %H:%M:%S')
);
`;
