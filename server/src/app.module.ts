import { Module, OnApplicationShutdown, OnModuleDestroy, BeforeApplicationShutdown } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { DatabaseModule } from './database/database.module';
import { EventsModule } from './events/events.module';
import { BrowserModule } from './browser/browser.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { ApiModule } from './api/api.module';
import { ContextManagerService } from './browser/context-manager.service';
import { stopAll as stopScheduler } from './scheduler/scheduler';
import * as duck from './db/duck';
import fs from 'fs';

/** Synchronous logging: survives process.exit while stdout is a pipe. */
function syncLog(line: string): void {
  try { fs.writeSync(1, line + '\n'); } catch { /* stdout closed */ }
}

/** Never let shutdown exceed the container stop grace period (10s by default). */
const SHUTDOWN_STEP_TIMEOUT_MS = 5000;

function withTimeout<T>(promise: Promise<T>): Promise<T | undefined> {
	return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(resolve, SHUTDOWN_STEP_TIMEOUT_MS))]);
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    EventsModule,
    BrowserModule,
    SchedulerModule,
    ApiModule,
  ],
})
export class AppModule implements OnModuleDestroy, BeforeApplicationShutdown, OnApplicationShutdown {
  constructor(
    private readonly contextManager: ContextManagerService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    syncLog('[shutdown] onModuleDestroy');
  }

  async beforeApplicationShutdown(): Promise<void> {
    syncLog('[shutdown] beforeApplicationShutdown');
  }

  async onApplicationShutdown(): Promise<void> {
    syncLog('[shutdown] application shutdown hook started');
    try {
      // Order matters: a torn DuckDB write corrupts the file, so stop scheduling
      // new work and flush + close the database FIRST — the browser teardown is
      // slower and must not eat the grace period before SIGKILL lands mid-write.
      stopScheduler();
      await withTimeout(duck.drain());
      duck.close();
      syncLog('[shutdown] scheduler stopped, database flushed and closed');
      // Persist browser login state and close the Playwright browser (best-effort).
      await withTimeout(this.contextManager.shutdownBrowser().catch(() => {}));
      syncLog('[shutdown] cleanup finished');
    } catch (err) {
      // Never let cleanup errors block the process exit path.
      syncLog(`[shutdown] cleanup failed: ${(err as Error).message || err}`);
    }
  }
}
