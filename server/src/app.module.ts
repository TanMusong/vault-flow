import { Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { DatabaseModule } from './database/database.module';
import { EventsModule } from './events/events.module';
import { BrowserModule } from './browser/browser.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { ApiModule } from './api/api.module';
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
export class AppModule implements OnApplicationShutdown {
  constructor(
    private readonly contextManager: ContextManagerService,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    // Persist browser login state and close the Playwright browser.
    await this.contextManager.shutdownBrowser().catch(() => {});
    // Flush queued writes and close the DuckDB connection.
    await duck.drain().catch(() => {});
    duck.close();
  }
}
