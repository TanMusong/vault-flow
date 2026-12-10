import { Controller, Get, Query } from '@nestjs/common';
import { StoreService } from '../database/store.service';

const SERVER_START_TIME = Date.now();

@Controller('api')
export class StatsController {
  constructor(private readonly store: StoreService) {}

  /** `?scope=sidebar` returns the compact sidebar counters, otherwise the full stats. */
  @Get('stats')
  async getStats(@Query('scope') scope?: string) {
    if (scope === 'sidebar') {
      const { totalCompleted, taskRunsSuccess, taskRunsFailed } = await this.store.getAllTaskStats();
      return {
        serverStartTime: SERVER_START_TIME,
        taskRunsSuccess,
        taskRunsFailed,
        totalDownloadsSuccess: totalCompleted,
      };
    }
    const now = Date.now();
    const tasks = await this.store.getTasks();
    let enabled = 0;
    let running = 0;
    let waiting = 0;
    for (const t of tasks) {
      if (!t.paused) enabled++;
      if (!t.paused && t.run_state === 1) running++;
      if (!t.paused && t.run_state === 2) waiting++;
    }
    const { totalCompleted, totalSize } = await this.store.getAllTaskStats();
    let sizeStr = '';
    if (totalSize >= 1073741824) sizeStr = (totalSize / 1073741824).toFixed(1) + ' GB';
    else if (totalSize >= 1048576) sizeStr = (totalSize / 1048576).toFixed(1) + ' MB';
    else if (totalSize >= 1024) sizeStr = (totalSize / 1024).toFixed(1) + ' KB';
    else sizeStr = totalSize + ' B';
    return { total: tasks.length, enabled, running, waiting, completed: totalCompleted, totalSize: sizeStr };
  }
}
