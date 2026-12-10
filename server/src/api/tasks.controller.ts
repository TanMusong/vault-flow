import { Controller, Get, Post, Put, Delete, Body, Param, Query, BadRequestException, NotFoundException } from '@nestjs/common';
import * as store from '../db/store';
import * as runner from '../browser/runner';
import * as scheduler from '../scheduler/scheduler';
import { events } from '../events';
import { ProviderStorageService } from '../provider/provider-storage.service';
import * as registry from '../browser/registry';
import { maskTaskConfig, collectPasswordKeys } from '../provider/config-mask';
import { TaskState } from '../types';

function parseTaskInterval(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  const interval = Number(value);
  if (!Number.isFinite(interval) || interval < 600) return null;
  return Math.floor(interval);
}

@Controller('api')
export class TasksController {
  constructor(
    private readonly providerStorage: ProviderStorageService,
  ) {}

  /**
   * List tasks — the single list endpoint.
   * `?active=1` keeps only unpaused tasks; `?limit=N` caps the result.
   * Always sorted running-soon-first.
   */
  @Get('tasks')
  async getTasks(@Query('active') active?: string, @Query('limit') limit?: string) {
    const now = Date.now();
    let tasks = await store.getTasks();
    if (active === '1' || active === 'true') {
      tasks = tasks.filter(t => !t.paused);
    }
    tasks.sort(function(a, b) {
      var aRunning = !a.paused && a.next_run && new Date(a.next_run).getTime() <= now;
      var bRunning = !b.paused && b.next_run && new Date(b.next_run).getTime() <= now;
      if (aRunning && !bRunning) return -1;
      if (!aRunning && bRunning) return 1;
      return 0;
    });
    const l = parseInt(limit || '', 10);
    if (l > 0) tasks = tasks.slice(0, l);
    return tasks.map(t => {
      const reg = registry.getSite(t.site);
      return { ...maskTaskConfig(t, reg?.manifest?.config), progress: runner.getTaskProgress(t.id) };
    });
  }

  @Get('tasks/:id')
  async getTask(@Param('id') id: string) {
    const task = await store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');
    const registered = registry.getSite(task.site);
    return { ...maskTaskConfig(task, registered?.manifest?.config), progress: runner.getTaskProgress(task.id) };
  }

  @Post('tasks')
  async createTask(@Body() body: { site?: string; id?: string; interval?: number; config?: Record<string, unknown>; login?: { cookies?: string } }) {
    if (!body.site) throw new BadRequestException('site required');
    const configData = body.config || {};

    const interval = parseTaskInterval(body.interval, 1800);
    if (interval === null) throw new BadRequestException('interval must be at least 600 seconds');

    let taskId: string | undefined;
    try {
      // `id` carries a pre-generated task id from a QR login session so the
      // browser context created during scanning is reused by the task.
      if (body.id) {
        if (await store.getTask(body.id)) throw new BadRequestException('task id already exists');
        taskId = body.id;
      } else {
        taskId = store.generateTaskId();
      }

      // Manual cookie login: cookies are the login state and go straight into
      // the task's BrowserContext (never into config).
      if (body.login?.cookies) {
        await runner.applyLoginCookies(body.site, taskId, body.login.cookies);
      }

      // addTask doubles as the login verification hook — a task is only
      // created once the provider confirms the login state.
      const { name } = await runner.addTask(body.site, configData, taskId);

      await store.addTask({
        id: taskId,
        name,
        site: body.site,
        interval,
        config: configData,
      });

      scheduler.scheduleTask((await store.getTask(taskId))!);
      await store.addLog(taskId, 'info', `Task created for ${body.site}`);
      const created = await store.getTask(taskId);
      const reg = registry.getSite(body.site);
      return maskTaskConfig(created!, reg?.manifest?.config);
    } catch (err) {
      // A failed create must not leave login state behind for the unused id.
      if (taskId) await runner.cleanupIfUncreated(body.site!, taskId).catch(() => { });
      throw new BadRequestException((err as Error).message);
    }
  }

  /** Start a QR login session; returns the pre-generated task id and first QR image. */
  @Post('tasks/qrcode/start')
  async startQrcode(@Body() body: { site?: string; taskId?: string; config?: Record<string, unknown> }) {
    if (!body.site) throw new BadRequestException('site required');
    const taskId = body.taskId || store.generateTaskId();
    try {
      const { image } = await runner.getQrcode(body.site, taskId, body.config || {});
      return { taskId, image };
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  /** Cancel an ongoing QR login session. */
  @Post('tasks/qrcode/cancel')
  async cancelQrcode(@Body() body: { site?: string; taskId?: string }) {
    if (!body.site || !body.taskId) throw new BadRequestException('site and taskId required');
    await runner.cancelQrcode(body.site, body.taskId, {});
    return { ok: true };
  }

  /**
   * Re-login for a task: write cookies into its BrowserContext and/or update
   * credentials, verify the login through the provider's addTask, then clear
   * the login-expired state and resume scheduling.
   */
  @Post('tasks/:id/login')
  async loginTask(@Param('id') id: string, @Body() body: { cookies?: string; config?: Record<string, unknown> }) {
    const task = await store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');
    try {
      await runner.loginTask(id, { cookies: body.cookies, config: body.config });
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    await store.addLog(id, 'info', 'Login refreshed');
    const updated = await store.getTask(id);
    await scheduler.rescheduleTask(id);
    const reg = registry.getSite(task.site);
    return { ok: true, task: maskTaskConfig(updated!, reg?.manifest?.config) };
  }

  @Put('tasks/:id')
  async updateTask(@Param('id') id: string, @Body() body: { name?: string; interval?: number; paused?: boolean; config?: Record<string, unknown> }) {
    const task = await store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');

    if (body.interval !== undefined) {
      const interval = parseTaskInterval(body.interval, 1800);
      if (interval === null) throw new BadRequestException('interval must be at least 600 seconds');
      body.interval = interval;
    }

    // The editable task name lives in config.taskName (provider config item);
    // keep the task row's display name in sync with it.
    if (body.config && typeof body.config.taskName === 'string') {
      body.name = body.config.taskName;
    }

    // Restore password fields that frontend sent as empty (masked) values
    if (body.config) {
      const registered = registry.getSite(task.site);
      if (registered?.manifest?.config) {
        const pwKeys = collectPasswordKeys(registered.manifest.config);
        for (const key of pwKeys) {
          if (body.config[key] === '') {
            body.config[key] = task.config[key];
          }
        }
      }
    }

    // Notify provider BEFORE persisting — per contract, error prevents save
    if (body.config !== undefined) {
      await runner.updateTaskConfig(id, body.config);
    }

    const updated = await store.updateTask(id, body);
    if (!updated) throw new NotFoundException('Task not found');

    await store.addLog(id, 'info', 'Task config updated');
    await scheduler.rescheduleTask(updated.id);
    const reg = registry.getSite(task.site);
    return maskTaskConfig(updated, reg?.manifest?.config);
  }

  @Delete('tasks/:id')
  async deleteTask(@Param('id') id: string) {
    const task = await store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');

    if (runner.isRunning(id)) {
      throw new BadRequestException('Cannot delete a running task; stop it first');
    }

    await runner.deleteTask(id);

    await store.addLog(id, 'info', 'Task deleted');
    scheduler.clearTask(id);
    this.providerStorage.deleteStorageFile(id);
    await store.deleteTask(id);
    return { ok: true };
  }

  @Post('tasks/:id/run')
  async runTask(@Param('id') id: string) {
    const task = await store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');
    if (task.last_state === TaskState.LoginExpired) {
      throw new BadRequestException('login expired');
    }
    if (runner.isRunning(id)) {
      await store.addLog(id, 'warn', 'Duplicate run ignored, task already running');
      return { error: 'error.task_running', statusCode: 409 };
    }
    await store.addLog(id, 'info', 'Manual run triggered');
    await store.setTaskRunState(id, { nextRun: new Date().toISOString() });
    await scheduler.rescheduleTask(id, true);
    return { ok: true };
  }

  @Post('tasks/:id/pause')
  async pauseTask(@Param('id') id: string) {
    const paused = await store.toggleTaskPause(id);
    if (paused) {
      scheduler.clearTask(id);
      await store.setTaskRunState(id, { nextRun: null });
    } else {
      await scheduler.rescheduleTask(id);
    }
    await store.addLog(id, 'info', paused ? 'Task paused' : 'Task resumed');
    events.emitTaskPaused(id, paused);
    return { ok: true, paused };
  }

  @Delete('tasks/:id/downloads')
  async clearTaskDownloads(@Param('id') id: string) {
    await store.clearDownloads(id);
    return { ok: true };
  }

  @Get('tasks/:id/logs')
  async getTaskLogs(@Param('id') id: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    const l = Math.min(Math.max(parseInt(limit || '50', 10) || 50, 1), 500);
    const o = Math.max(parseInt(offset || '0', 10) || 0, 0);
    return store.getLogs(id, l, o);
  }
}
