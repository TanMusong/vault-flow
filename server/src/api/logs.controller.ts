import { Controller, Get, Delete, Query } from '@nestjs/common';
import * as store from '../db/store';
import { LogLevel } from '../types';

const VALID_LOG_LEVELS = Object.values(LogLevel);

@Controller('api')
export class LogsController {
  
  @Get('logs')
  async getAllLogs(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('level') level?: string
  ) {
    const l = Math.min(Math.max(parseInt(limit || '50', 10) || 50, 1), 500);
    const o = Math.max(parseInt(offset || '0', 10) || 0, 0);
    const validLevel = level && VALID_LOG_LEVELS.includes(level as LogLevel)
      ? (level as LogLevel)
      : undefined;
    return store.getAllLogs(l, o, validLevel);
  }

  @Delete('logs')
  async clearLogs() {
    await store.clearLogs();
    return { ok: true };
  }
}
