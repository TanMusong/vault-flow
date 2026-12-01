import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
loadEnv({ path: path.join(__dirname, '..', '.env') });
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { AppModule } from './app.module';
import { beginStep, completeStep, markReady, markError, isReady, getInitStatus, setSetupRequired } from './init-status';
import { init as initStore, getTasks, fixStaleDownloading, resetStaleRunStates } from './db/store';
import { init as initRegistry } from './browser/registry';
import { startAll as startScheduler } from './scheduler/scheduler';
import { resolvePaths, setActivePaths, getActivePaths } from './config/paths';
import { registerStartupHook, triggerStartup } from './config/setup';
import { VersionCheckService } from './provider/version-check.service';
import { CoreVersionCheckService } from './provider/core-version-check.service';

const SERVER_PORT = parseInt(process.env.SERVER_PORT || '', 10) || 3000;
const WEB_PORT = parseInt(process.env.WEB_PORT || '', 10) || 5000;
const SERVE_STATIC = process.env.SERVE_STATIC === 'true';
const HOST = SERVE_STATIC ? (process.env.WEB_HOST || '0.0.0.0') : (process.env.SERVER_HOST || '127.0.0.1');
const PORT = SERVE_STATIC ? WEB_PORT : SERVER_PORT;

/**
 * The API is only meant to be reached through the web UI, and that must not
 * cost the user any configuration: when API_TOKEN is not set, a per-install
 * secret is generated and persisted next to the database. The web UI receives
 * it as an httpOnly cookie on page load and every later API call carries it.
 *
 * Resolution is lazy: before first-run setup finishes the data directory is
 * unknown, so a transient in-memory token covers the wizard session and is
 * persisted to DATA_DIR/.api-token once the startup sequence runs.
 */
let apiToken: string | null = null;

function getApiToken(): string {
  if (apiToken) return apiToken;
  if (process.env.API_TOKEN) {
    apiToken = process.env.API_TOKEN;
    return apiToken;
  }
  const paths = getActivePaths();
  if (paths) {
    try {
      const existing = fs.readFileSync(path.join(paths.dataDir, '.api-token'), 'utf-8').trim();
      if (existing) {
        apiToken = existing;
        return apiToken;
      }
    } catch { /* first start: no token yet */ }
  }
  apiToken = crypto.randomBytes(32).toString('hex');
  return apiToken;
}

function persistApiToken(): void {
  if (process.env.API_TOKEN) return; // explicitly configured — nothing to persist
  const paths = getActivePaths();
  if (!paths) return;
  const file = path.join(paths.dataDir, '.api-token');
  try {
    const existing = fs.readFileSync(file, 'utf-8').trim();
    if (existing) {
      apiToken = existing;
      return;
    }
  } catch { /* no stored token yet */ }
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.writeFileSync(file, getApiToken(), { encoding: 'utf-8', mode: 0o600 });
  } catch (err) {
    console.error('[auth] Failed to persist API token:', (err as Error).message);
  }
}

function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.startsWith('/api')) return next();
  const headerKey = (req.headers['x-api-key'] as string) || '';
  const bearerKey = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const queryKey = (req.query.api_key as string) || '';
  const cookieKey = (req.headers.cookie || '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('vf_api_key='))
    ?.slice('vf_api_key='.length) || '';
  // Any matching credential passes; the web UI uses the httpOnly cookie that
  // the static handler below sets on page load. One stale/wrong channel must
  // not shadow a valid one.
  const token = getApiToken();
  if (headerKey === token || bearerKey === token || queryKey === token || cookieKey === token) {
    return next();
  }
  // Local processes (healthchecks, tools on the server host) need no token.
  const ip = req.ip || req.socket.remoteAddress || '';
  if (isLoopback(ip)) {
    return next();
  }
  res.status(401).json({ message: 'Unauthorized' });
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();
  const expressApp = app.getHttpAdapter().getInstance();

  // Boot status endpoint — registered before the gate so it works from the very
  // first moment the web UI loads, even while the API is still initializing.
  expressApp.get('/api/bootstrap/status', (_req: Request, res: Response) => {
    res.json(getInitStatus());
  });

  // Hold all other API traffic until initialization has finished. The setup
  // endpoints stay reachable so the first-run wizard can complete on a fresh
  // install, where the startup sequence is deliberately held back.
  expressApp.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (isReady()) return next();
    // Mounted at /api, so req.path is the stripped suffix ('/setup', not '/api/setup').
    if (req.path === '/setup') return next();
    res.status(503).json({ message: 'initializing' });
  });

  // Restrict CORS: same-origin (SERVE_STATIC / Vite proxy) needs none; allow only localhost origins.
  app.enableCors({
    origin: [
      `http://localhost:${WEB_PORT}`,
      `http://127.0.0.1:${WEB_PORT}`,
      `http://localhost:${SERVER_PORT}`,
      `http://127.0.0.1:${SERVER_PORT}`,
    ],
  });
  app.use(authMiddleware);

  // Serve web static files in Docker/production mode
  if (SERVE_STATIC) {
    const staticDir = path.join(__dirname, '..', '..', 'web', 'dist');
    // index: false so document routes fall through to the catch-all below,
    // which is what issues the auth cookie (serve-static would otherwise
    // answer "/" with index.html and skip it).
    app.useStaticAssets(staticDir, { index: false });
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      // Set auth cookie so <img>/<video>/EventSource (which cannot set headers) pass auth.
      res.cookie('vf_api_key', getApiToken(), { httpOnly: true, sameSite: 'strict', path: '/' });
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // First-run path setup: when the three directories are not configured yet
  // (env or config file), hold the startup sequence back until the wizard in
  // the web UI submits them (POST /api/setup releases it via the hook below).
  const resolvedPaths = resolvePaths();
  if (resolvedPaths) {
    setActivePaths(resolvedPaths);
  } else {
    setSetupRequired(true);
  }
  registerStartupHook(() => {
    void runStartupSequence(app);
  });

  // Bring the web UI up first; heavy initialization runs below in the background
  // and its progress is reported via /api/bootstrap/status.
  await app.listen(PORT, HOST);
  console.log(`Server running at http://${HOST}:${PORT}`);

  if (resolvedPaths) {
    triggerStartup();
  }
}

/**
 * Startup sequence that used to block `listen()` via onModuleInit hooks.
 * Each step is surfaced to the boot screen in the web UI.
 */
async function runStartupSequence(app: NestExpressApplication): Promise<void> {
  try {
    persistApiToken();
    setSetupRequired(false);
    beginStep('database');
    await initStore();
    const tasks = await getTasks();
    for (const t of tasks) {
      const fixed = await fixStaleDownloading(t.id);
      if (fixed > 0) console.log(`[startup] Fixed ${fixed} stale downloading record(s) for task "${t.name}"`);
    }
    const staleCount = await resetStaleRunStates();
    if (staleCount > 0) console.log(`[startup] Reset ${staleCount} task(s) stuck in running state`);
    completeStep('database');

    beginStep('providers');
    initRegistry();
    completeStep('providers');

    beginStep('scheduler');
    await startScheduler();
    completeStep('scheduler');

    markReady();
    console.log('[startup] Initialization complete');

    // Post-ready housekeeping — never blocks or fails startup.
    app.get(VersionCheckService).checkAllProviders();
    void app.get(CoreVersionCheckService).check().catch(() => {});
  } catch (err) {
    markError((err as Error).message);
    console.error('[startup] Initialization failed:', err);
  }
}

bootstrap();
