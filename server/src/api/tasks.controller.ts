import { Controller, Get, Post, Put, Delete, Body, Param, Query, BadRequestException, NotFoundException } from '@nestjs/common';
import { StoreService } from '../database/store.service';
import { RunnerService } from '../browser/runner.service';
import { SchedulerService } from '../scheduler/scheduler.service';
import { EventHubService } from '../events/event-hub.service';
import { ProviderStorageService } from '../provider/provider-storage.service';
import { RegistryService } from '../browser/registry.service';
import { TaskState } from '../types';

function parseTaskInterval(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  const interval = Number(value);
  if (!Number.isFinite(interval) || interval < 600) return null;
  return Math.floor(interval);
}

/** Collect config keys that must be masked in API responses: `password: true` or type `cookies`. */
function collectPasswordKeys(manifestConfig: unknown[]): Set<string> {
  const keys = new Set<string>();
  const walk = (items: unknown[]) => {
    for (const item of items) {
      if (item && typeof item === 'object') {
        const obj = item as any;
        if ((obj.password || obj.type === 'cookies') && obj.key) keys.add(obj.key);
        if (obj.on) walk(obj.on);
        if (obj.off) walk(obj.off);
      }
    }
  };
  walk(manifestConfig);
  return keys;
}

/** Return a copy of the task with password-flagged config values replaced by ''. */
function maskTaskConfig(task: { config?: Record<string, unknown>; site: string }, manifestConfig?: unknown[]): typeof task {
  if (!manifestConfig || !task.config) return task;
  const pwKeys = collectPasswordKeys(manifestConfig);
  if (pwKeys.size === 0) return task;
  const masked = { ...task.config };
  for (const key of pwKeys) {
    if (masked[key] !== undefined) masked[key] = '';
  }
  return { ...task, config: masked };
}

@Controller('api')
export class TasksController {
  constructor(
    private readonly store: StoreService,
    private readonly runner: RunnerService,
    private readonly scheduler: SchedulerService,
    private readonly events: EventHubService,
    private readonly providerStorage: ProviderStorageService,
    private readonly registry: RegistryService,
  ) {}

  @Get('tasks')
  async getTasks() {
    const tasks = await this.store.getTasks();
    return tasks.map(t => {
      const reg = this.registry.getSite(t.site);
      return { ...maskTaskConfig(t, reg?.manifest?.config), progress: this.runner.getTaskProgress(t.id) };
    });
  }

  @Get('tasks/all')
  async getAllTasks() {
    const now = Date.now();
    let tasks = await this.store.getTasks();
    tasks.sort(function(a, b) {
      var aRunning = !a.paused && a.next_run && new Date(a.next_run).getTime() <= now;
      var bRunning = !b.paused && b.next_run && new Date(b.next_run).getTime() <= now;
      if (aRunning && !bRunning) return -1;
      if (!aRunning && bRunning) return 1;
      return 0;
    });
    return tasks.map(t => {
      const reg = this.registry.getSite(t.site);
      return { ...maskTaskConfig(t, reg?.manifest?.config), progress: this.runner.getTaskProgress(t.id) };
    });
  }

  @Get('tasks/active')
  async getActiveTasks() {
    const now = Date.now();
    let tasks = await this.store.getTasks();
    tasks = tasks.filter(function(t) { return !t.paused; });
    tasks.sort(function(a, b) {
      var aRunning = a.next_run && new Date(a.next_run).getTime() <= now;
      var bRunning = b.next_run && new Date(b.next_run).getTime() <= now;
      if (aRunning && !bRunning) return -1;
      if (!aRunning && bRunning) return 1;
      return 0;
    });
    return tasks.slice(0, 4).map(t => {
      const reg = this.registry.getSite(t.site);
      return { ...maskTaskConfig(t, reg?.manifest?.config), progress: this.runner.getTaskProgress(t.id) };
    });
  }

  @Get('tasks/:id')
  async getTask(@Param('id') id: string) {
    const task = await this.store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');
    const registered = this.registry.getSite(task.site);
    return { ...maskTaskConfig(task, registered?.manifest?.config), progress: this.runner.getTaskProgress(task.id) };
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
        if (await this.store.getTask(body.id)) throw new BadRequestException('task id already exists');
        taskId = body.id;
      } else {
        taskId = this.store.generateTaskId();
      }

      // Manual cookie login: cookies are the login state and go straight into
      // the task's BrowserContext (never into config).
      if (body.login?.cookies) {
        await this.runner.applyLoginCookies(body.site, taskId, body.login.cookies);
      }

      // addTask doubles as the login verification hook — a task is only
      // created once the provider confirms the login state.
      const { name } = await this.runner.addTask(body.site, configData, taskId);

      await this.store.addTask({
        id: taskId,
        name,
        site: body.site,
        interval,
        config: configData,
      });

      this.scheduler.scheduleTask((await this.store.getTask(taskId))!);
      await this.store.addLog(taskId, 'info', `Task created for ${body.site}`);
      const created = await this.store.getTask(taskId);
      const reg = this.registry.getSite(body.site);
      return maskTaskConfig(created!, reg?.manifest?.config);
    } catch (err) {
      // A failed create must not leave login state behind for the unused id.
      if (taskId) await this.runner.cleanupIfUncreated(body.site!, taskId).catch(() => { });
      throw new BadRequestException((err as Error).message);
    }
  }

  /** Start a QR login session; returns the pre-generated task id and first QR image. */
  @Post('tasks/qrcode/start')
  async startQrcode(@Body() body: { site?: string; taskId?: string; config?: Record<string, unknown> }) {
    if (!body.site) throw new BadRequestException('site required');
    const taskId = body.taskId || this.store.generateTaskId();
    try {
      const { image } = await this.runner.getQrcode(body.site, taskId, body.config || {});
      return { taskId, image };
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }

  /** Cancel an ongoing QR login session. */
  @Post('tasks/qrcode/cancel')
  async cancelQrcode(@Body() body: { site?: string; taskId?: string }) {
    if (!body.site || !body.taskId) throw new BadRequestException('site and taskId required');
    await this.runner.cancelQrcode(body.site, body.taskId, {});
    return { ok: true };
  }

  /**
   * Re-login for a task: write cookies into its BrowserContext and/or update
   * credentials, verify the login through the provider's addTask, then clear
   * the login-expired state and resume scheduling.
   */
  @Post('tasks/:id/login')
  async loginTask(@Param('id') id: string, @Body() body: { cookies?: string; config?: Record<string, unknown> }) {
    const task = await this.store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');
    try {
      await this.runner.loginTask(id, { cookies: body.cookies, config: body.config });
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
    await this.store.addLog(id, 'info', 'Login refreshed');
    const updated = await this.store.getTask(id);
    await this.scheduler.rescheduleTask(id);
    const reg = this.registry.getSite(task.site);
    return { ok: true, task: maskTaskConfig(updated!, reg?.manifest?.config) };
  }

  @Put('tasks/:id')
  async updateTask(@Param('id') id: string, @Body() body: { name?: string; interval?: number; paused?: boolean; config?: Record<string, unknown> }) {
    const task = await this.store.getTask(id);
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
      const registered = this.registry.getSite(task.site);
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
      await this.runner.updateTaskConfig(id, body.config);
    }

    const updated = await this.store.updateTask(id, body);
    if (!updated) throw new NotFoundException('Task not found');

    await this.store.addLog(id, 'info', 'Task config updated');
    await this.scheduler.rescheduleTask(updated.id);
    const reg = this.registry.getSite(task.site);
    return maskTaskConfig(updated, reg?.manifest?.config);
  }

  @Delete('tasks/:id')
  async deleteTask(@Param('id') id: string) {
    const task = await this.store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');

    if (this.runner.isRunning(id)) {
      throw new BadRequestException('Cannot delete a running task; stop it first');
    }

    await this.runner.deleteTask(id);

    await this.store.addLog(id, 'info', 'Task deleted');
    this.scheduler.clearTask(id);
    this.providerStorage.deleteStorageFile(id);
    await this.store.deleteTask(id);
    return { ok: true };
  }

  @Post('tasks/:id/run')
  async runTask(@Param('id') id: string) {
    const task = await this.store.getTask(id);
    if (!task) throw new NotFoundException('Task not found');
    if (task.last_state === TaskState.LoginExpired) {
      throw new BadRequestException('login expired');
    }
    if (this.runner.isRunning(id)) {
      await this.store.addLog(id, 'warn', 'Duplicate run ignored, task already running');
      return { error: 'error.task_running', statusCode: 409 };
    }
    await this.store.addLog(id, 'info', 'Manual run triggered');
    await this.store.setTaskRunState(id, { nextRun: new Date().toISOString() });
    await this.scheduler.rescheduleTask(id, true);
    return { ok: true };
  }

  @Post('tasks/:id/pause')
  async pauseTask(@Param('id') id: string) {
    const paused = await this.store.toggleTaskPause(id);
    if (paused) {
      this.scheduler.clearTask(id);
      await this.store.setTaskRunState(id, { nextRun: null });
    } else {
      await this.scheduler.rescheduleTask(id);
    }
    await this.store.addLog(id, 'info', paused ? 'Task paused' : 'Task resumed');
    this.events.emitTaskPaused(id, paused);
    return { ok: true, paused };
  }

  @Get('tasks/:id/downloads')
  async getTaskDownloads(@Param('id') id: string, @Query('offset') offset?: string, @Query('limit') limit?: string) {
    const o = Math.max(parseInt(offset || '0', 10) || 0, 0);
    const l = Math.min(Math.max(parseInt(limit || '20', 10) || 20, 1), 500);
    const all = await this.store.getDownloads(id, l, o);
    return { total: all.total, items: all.items };
  }

  @Delete('tasks/:id/downloads')
  async clearTaskDownloads(@Param('id') id: string) {
    await this.store.clearDownloads(id);
    return { ok: true };
  }

  @Get('tasks/:id/logs')
  async getTaskLogs(@Param('id') id: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    const l = Math.min(Math.max(parseInt(limit || '50', 10) || 50, 1), 500);
    const o = Math.max(parseInt(offset || '0', 10) || 0, 0);
    return this.store.getLogs(id, l, o);
  }
}
