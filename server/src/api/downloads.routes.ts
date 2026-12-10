import { Router } from 'express';
import * as store from '../db/store';
import { asyncRoute } from '../http/errors';

export const downloadsRouter: Router = Router();

/** One endpoint for every view (recent list, per-task list). */
downloadsRouter.get('/api/downloads', asyncRoute(async (req) => {
	const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : undefined;
	const l = Math.min(parseInt(String(req.query.limit || '20'), 10) || 20, 200);
	const o = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);
	return store.getUnifiedDownloads({ limit: l, offset: o, taskId });
}));
