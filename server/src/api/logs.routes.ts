import { Router } from 'express';
import * as store from '../db/store';
import { LogLevel } from '../types';
import { asyncRoute } from '../http/errors';

const VALID_LOG_LEVELS = Object.values(LogLevel);

export const logsRouter: Router = Router();

logsRouter.get('/api/logs', asyncRoute(async (req) => {
	const l = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10) || 50, 1), 500);
	const o = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);
	const level = typeof req.query.level === 'string' ? req.query.level : undefined;
	const validLevel = level && VALID_LOG_LEVELS.includes(level as LogLevel) ? (level as LogLevel) : undefined;
	return store.getAllLogs(l, o, validLevel);
}));

logsRouter.delete('/api/logs', asyncRoute(async () => {
	await store.clearLogs();
	return { ok: true };
}));
