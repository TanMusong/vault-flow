import { Router } from 'express';
import * as store from '../db/store';
import { asyncRoute } from '../http/errors';

const SERVER_START_TIME = Date.now();

export const statsRouter: Router = Router();

/** `?scope=sidebar` returns the compact sidebar counters, otherwise the full stats. */
statsRouter.get('/api/stats', asyncRoute(async (req) => {
	if (req.query.scope === 'sidebar') {
		const { totalCompleted, taskRunsSuccess, taskRunsFailed } = await store.getAllTaskStats();
		return {
			serverStartTime: SERVER_START_TIME,
			taskRunsSuccess,
			taskRunsFailed,
			totalDownloadsSuccess: totalCompleted,
		};
	}
	const tasks = await store.getTasks();
	let enabled = 0;
	let running = 0;
	let waiting = 0;
	for (const t of tasks) {
		if (!t.paused) enabled++;
		if (!t.paused && t.run_state === 1) running++;
		if (!t.paused && t.run_state === 2) waiting++;
	}
	const { totalCompleted, totalSize } = await store.getAllTaskStats();
	let sizeStr = '';
	if (totalSize >= 1073741824) sizeStr = (totalSize / 1073741824).toFixed(1) + ' GB';
	else if (totalSize >= 1048576) sizeStr = (totalSize / 1048576).toFixed(1) + ' MB';
	else if (totalSize >= 1024) sizeStr = (totalSize / 1024).toFixed(1) + ' KB';
	else sizeStr = totalSize + ' B';
	return { total: tasks.length, enabled, running, waiting, completed: totalCompleted, totalSize: sizeStr };
}));
