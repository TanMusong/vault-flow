import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import path from 'path';
loadEnv({ path: path.join(__dirname, '..', '.env') });
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { AppModule } from './app.module';
import { beginStep, completeStep, markReady, markError, isReady, getInitStatus } from './init-status';
import { init as initStore, getTasks, fixStaleDownloading, resetStaleRunStates } from './db/store';
import { init as initRegistry } from './browser/registry';
import { startAll as startScheduler } from './scheduler/scheduler';
import { VersionCheckService } from './provider/version-check.service';
import { CoreVersionCheckService } from './provider/core-version-check.service';

const SERVER_PORT = parseInt(process.env.SERVER_PORT || '', 10) || 3000;
const WEB_PORT = parseInt(process.env.WEB_PORT || '', 10) || 5000;
const SERVE_STATIC = process.env.SERVE_STATIC === 'true';
const HOST = SERVE_STATIC ? (process.env.WEB_HOST || '0.0.0.0') : (process.env.SERVER_HOST || '127.0.0.1');
const PORT = SERVE_STATIC ? WEB_PORT : SERVER_PORT;
const API_TOKEN = process.env.API_TOKEN || '';

function isLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.startsWith('/api')) return next();
  // Authenticated mode: API_TOKEN configured
  if (API_TOKEN) {
    const headerKey = (req.headers['x-api-key'] as string) || '';
    const bearerKey = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const queryKey = (req.query.api_key as string) || '';
    const cookieKey = (req.headers.cookie || '')
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith('vf_api_key='))
      ?.slice('vf_api_key='.length) || '';
    const provided = headerKey || bearerKey || queryKey || cookieKey;
    if (provided !== API_TOKEN) {
      res.status(401).json({ message: 'Unauthorized' });
      return;
    }
    return next();
  }
  // No token configured: loopback only
  const ip = req.ip || req.socket.remoteAddress || '';
  if (!isLoopback(ip)) {
    res.status(403).json({ message: 'API_TOKEN not configured; only localhost is allowed' });
    return;
  }
  next();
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

  // Hold all other API traffic until initialization has finished.
  expressApp.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    if (isReady()) return next();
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
    app.useStaticAssets(staticDir);
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      // Set auth cookie so <img>/<video>/EventSource (which cannot set headers) pass auth.
      if (API_TOKEN) {
        res.cookie('vf_api_key', API_TOKEN, { httpOnly: true, sameSite: 'strict', path: '/' });
      }
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // Bring the web UI up first; heavy initialization runs below in the background
  // and its progress is reported via /api/bootstrap/status.
  await app.listen(PORT, HOST);
  console.log(`Server running at http://${HOST}:${PORT}`);

  void runStartupSequence(app);
}

/**
 * Startup sequence that used to block `listen()` via onModuleInit hooks.
 * Each step is surfaced to the boot screen in the web UI.
 */
async function runStartupSequence(app: NestExpressApplication): Promise<void> {
  try {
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
