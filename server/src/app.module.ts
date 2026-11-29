import { Module, OnModuleInit, OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { DatabaseModule } from './database/database.module';
import { EventsModule } from './events/events.module';
import { BrowserModule } from './browser/browser.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { ApiModule } from './api/api.module';
import { StoreService } from './database/store.service';
import { SchedulerService } from './scheduler/scheduler.service';
import { ContextManagerService } from './browser/context-manager.service';
import * as duck from './db/duck';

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
export class AppModule implements OnModuleInit, OnApplicationShutdown {
  constructor(
    private readonly store: StoreService,
    private readonly scheduler: SchedulerService,
    private readonly contextManager: ContextManagerService,
  ) {}

  async onModuleInit() {
    // Fix stale downloading records on startup
    const tasks = await this.store.getTasks();
    for (const t of tasks) {
      const fixed = await this.store.fixStaleDownloading(t.id);
      if (fixed > 0) console.log(`[startup] Fixed ${fixed} stale downloading record(s) for task "${t.name}"`);
    }

    // Reset tasks stuck in running state from a previous crash
    const staleCount = await this.store.resetStaleRunStates();
    if (staleCount > 0) console.log(`[startup] Reset ${staleCount} task(s) stuck in running state`);

    // Start scheduler for all non-paused tasks
    await this.scheduler.startAll();
  }

  async onApplicationShutdown(): Promise<void> {
    // Persist browser login state and close the Playwright browser.
    await this.contextManager.shutdownBrowser().catch(() => {});
    // Flush queued writes and close the DuckDB connection.
    await duck.drain().catch(() => {});
    duck.close();
  }
}
