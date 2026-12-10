import { Router } from 'express';
import { config, getLocale, setLocale } from '../config';
import { coreVersionCheck } from '../provider/core-version-check.service';
import { asyncRoute, ApiError } from '../http/errors';
import { getAppVersion } from '../version';

/**
 * Single source for "what is this app / how is it configured / is there an
 * update" — replaces the old /info + /global + /version trio.
 */
export const metaRouter: Router = Router();

metaRouter.get('/api/meta', asyncRoute(async () => {
	return {
		version: getAppVersion(),
		locale: getLocale(),
		paths: {
			downloadDir: config.downloadDir,
			dataDir: config.databaseDir,
			providerDir: config.providerDir,
		},
		maxRunningTasks: config.maxRunningTasks,
		maxConcurrentDownloads: config.maxConcurrentDownloads,
		// Awaited explicitly: a nested Promise would serialize to {}.
		update: await coreVersionCheck.getVersionInfoWithCheck(),
	};
}));

metaRouter.put('/api/meta', asyncRoute(async (req) => {
	const body = req.body as { locale?: string };
	if (body?.locale) {
		try {
			setLocale(body.locale);
		} catch (err) {
			throw new ApiError(400, (err as Error).message);
		}
	}
	return { locale: getLocale() };
}));
