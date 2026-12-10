import * as store from '../db/store';
import { runTask, getRunningCount } from '../browser/runner';
import type { Task } from '../types';
import { TaskState } from '../types';
import { events } from '../events';
import { config } from '../config';

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Login-expired tasks stop their schedule timer (like paused) until the user re-logs in. */
function isStopped(task: Task): boolean {
	return task.paused || task.last_state === TaskState.LoginExpired;
}

function msToNext(intervalMs: number, nextRun: string | null): number {
	if (!nextRun) return intervalMs;
	const remaining = new Date(nextRun).getTime() - Date.now();
	if (remaining < 0) return 0; // overdue → run immediately
	return remaining;
}

/** Set (or replace) a task's timer, always clearing any previous one. */
function setTimer(taskId: string, delay: number, fn: () => void): void {
	clearTask(taskId);
	const timer = setTimeout(fn, delay);
	timers.set(taskId, timer);
}

/**
 * Shared "run task then reschedule" logic used by both the interval tick
 * and the queue dequeue path.
 */
async function executeAndReschedule(taskId: string): Promise<void> {
	const current = await store.getTask(taskId);
	if (!current || isStopped(current)) return;

	if (getRunningCount() >= config.maxRunningTasks) {
		await store.setTaskRunState(taskId, { run_state: 2 });
		console.log(`[scheduler] Task "${current.name}" queued (${getRunningCount()}/${config.maxRunningTasks} slots used)`);
		// A slot may have freed between the check and here.
		kickQueue();
		return;
	}

	console.log(`[scheduler] Running task: ${current.name} (${current.id})`);
	try {
		await runTask(taskId);
	} catch (err) {
		if ((err as Error).message === 'error.no_slot') {
			// Lost the race for the last slot — queue instead of failing.
			await store.setTaskRunState(taskId, { run_state: 2 });
			console.log(`[scheduler] Task "${current.name}" queued (slots taken mid-run)`);
			return;
		}
		console.error(`[scheduler] Task ${taskId} failed:`, (err as Error).message);
		store.addLog(taskId, 'error', `Scheduler run failed: ${(err as Error).message}`);
	}

	const updated = await store.getTask(taskId);
	if (updated && !isStopped(updated)) {
		const delayMs = updated.interval * 1000;
		const nextRun = new Date(Date.now() + delayMs).toISOString();
		setTimer(taskId, delayMs, () => {
			void executeAndReschedule(taskId).catch((err) => console.error('[scheduler] tick failed:', (err as Error).message));
		});
		await store.setTaskRunState(taskId, { nextRun });
		events.emitSchedulerUpdated(taskId, nextRun);
	}
	// A run just freed a slot — start the next waiting task immediately.
	kickQueue();
}

function scheduleTask(task: Task, immediate?: boolean): void {
	clearTask(task.id);
	if (isStopped(task)) return;

	const intervalMs = (task.interval || 1800) * 1000;
	const delay = immediate ? 0 : msToNext(intervalMs, task.next_run);

	setTimer(task.id, delay, () => {
		void executeAndReschedule(task.id).catch((err) => console.error('[scheduler] tick failed:', (err as Error).message));
	});

	const nextRun = new Date(Date.now() + delay).toISOString();
	void store.setTaskRunState(task.id, { nextRun }).catch((err) => console.error('[scheduler] setTaskRunState failed:', (err as Error).message));
	events.emitSchedulerUpdated(task.id, nextRun);
	console.log(`[scheduler] Task "${task.name}" scheduled in ${Math.round(delay / 1000)}s`);
}

// ─── Waiting-task queue (event-driven) ──────────────────────────────
//
// No polling: the queue drains whenever a run frees a slot (executeAnd-
// Reschedule's tail) or a task is queued. A tiny re-entrancy guard keeps two
// finishing runs from dequeuing the same waiting task.

let queueBusy = false;
let queuePending = false;

function kickQueue(): void {
	if (queueBusy) {
		queuePending = true;
		return;
	}
	queueBusy = true;
	void processQueue()
		.catch((err) => console.error('[scheduler] processQueue failed:', (err as Error).message))
		.finally(() => {
			queueBusy = false;
			if (queuePending) {
				queuePending = false;
				kickQueue();
			}
		});
}

async function processQueue(): Promise<void> {
	if (getRunningCount() >= config.maxRunningTasks) return;

	const tasks = await store.getTasks();
	const waiting = tasks
		.filter(t => !isStopped(t) && t.run_state === 2)
		.sort((a, b) => (a.next_run || '').localeCompare(b.next_run || ''));

	if (waiting.length === 0) return;

	const task = waiting[0];
	console.log(`[scheduler] Dequeuing task: ${task.name} (${task.id})`);

	// Clear any existing timer before the task runs so it can't double-fire.
	clearTask(task.id);
	void executeAndReschedule(task.id).catch((err) => console.error('[scheduler] runQueued failed:', (err as Error).message));
}

function clearTask(taskId: string): void {
	const timer = timers.get(taskId);
	if (timer !== undefined) {
		clearTimeout(timer);
		timers.delete(taskId);
	}
}

async function rescheduleTask(taskId: string, immediate?: boolean): Promise<void> {
	const task = await store.getTask(taskId);
	if (task) scheduleTask(task, immediate);
}

async function startAll(): Promise<void> {
	const tasks = await store.getTasks();
	for (const task of tasks) {
		if (!isStopped(task)) scheduleTask(task);
	}
	console.log(`[scheduler] Started ${tasks.filter(t => !isStopped(t)).length} tasks`);
}

function stopAll(): void {
	for (const [id] of timers) clearTask(id);
	timers.clear();
}

export { scheduleTask, clearTask, rescheduleTask, startAll, stopAll };
