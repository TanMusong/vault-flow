import { Router } from 'express';
import * as runner from '../browser/runner';
import { asyncRoute, ApiError } from '../http/errors';

/**
 * Config verification — a dry-run of the provider's addTask (no disk writes,
 * stable per-site browser context); see runner.verifyTask.
 */
export const verifyRouter: Router = Router();

verifyRouter.post('/api/verify', asyncRoute(async (req) => {
	const body = req.body as { site?: string; config?: Record<string, unknown> };
	if (!body.site) throw new ApiError(400, 'site required');
	try {
		const result = await runner.verifyTask(body.site, body.config || {});
		return { ok: true, username: result.name };
	} catch (err) {
		return { ok: false, error: (err as Error).message };
	}
}));
