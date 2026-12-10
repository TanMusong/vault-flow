import { Router } from 'express';
import { getEnvironmentStatus, startEnvironmentDownload } from '../browser/environment';
import { asyncRoute } from '../http/errors';

/**
 * Environment component (Playwright Chromium) status/download endpoints for
 * the desktop app's first-run overlay (AGENTS.md §6). Docker builds ship the
 * browser, so the overlay never appears there.
 */
export const environmentRouter: Router = Router();

environmentRouter.get('/api/environment/status', asyncRoute(async () => getEnvironmentStatus()));

environmentRouter.post('/api/environment/download', asyncRoute(async () => startEnvironmentDownload()));
