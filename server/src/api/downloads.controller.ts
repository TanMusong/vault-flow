import { Controller, Get, Query } from '@nestjs/common';
import { StoreService } from '../database/store.service';

/**
 * Download history — one endpoint for every view (recent list, per-task list).
 */
@Controller('api')
export class DownloadsController {
  constructor(private readonly store: StoreService) {}

  @Get('downloads')
  async getDownloads(
    @Query('taskId') taskId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const l = Math.min(parseInt(limit || '20', 10) || 20, 200);
    const o = Math.max(parseInt(offset || '0', 10) || 0, 0);
    return this.store.getUnifiedDownloads({ limit: l, offset: o, taskId: taskId || undefined });
  }
}
