import { Router } from 'express';
import { applySetup, getSetupState } from '../startup';
import { asyncRoute, ApiError } from '../http/errors';

/**
 * First-run path setup API. Reachable before the rest of the API is ready
 * (see the 503 gate whitelist in main.ts) so the wizard can run on a fresh
 * install; once setup is done further POSTs are rejected.
 */
export const setupRouter: Router = Router();

setupRouter.get('/api/setup', asyncRoute(async () => getSetupState()));

setupRouter.post('/api/setup', asyncRoute(async (req) => {
	const body = req.body as { dataDir?: unknown; providerDir?: unknown; downloadDir?: unknown };
	try {
		applySetup({
			dataDir: typeof body?.dataDir === 'string' ? body.dataDir : '',
			providerDir: typeof body?.providerDir === 'string' ? body.providerDir : '',
			downloadDir: typeof body?.downloadDir === 'string' ? body.downloadDir : '',
		});
		return { ok: true };
	} catch (err) {
		throw new ApiError(400, (err as Error).message);
	}
}));
