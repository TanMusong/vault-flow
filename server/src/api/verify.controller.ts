import { Controller, Post, Body, BadRequestException } from '@nestjs/common';
import { RunnerService } from '../browser/runner.service';

/**
 * Config verification — a dry-run of the provider's addTask (no disk writes,
 * stable per-site browser context); see runner.verifyTask.
 */
@Controller('api')
export class VerifyController {
  constructor(private readonly runner: RunnerService) {}

  @Post('verify')
  async verify(@Body() body: { site?: string; config?: Record<string, unknown> }) {
    if (!body.site) throw new BadRequestException('site required');
    try {
      const result = await this.runner.verifyTask(body.site, body.config || {});
      return { ok: true, username: result.name };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}
