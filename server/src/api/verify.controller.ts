import { Controller, Post, Body, BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RunnerService } from '../browser/runner.service';
import { ProviderStorageService } from '../provider/provider-storage.service';

@Controller('api')
export class VerifyController {
  constructor(
    private readonly runner: RunnerService,
    private readonly providerStorage: ProviderStorageService,
  ) {}

  @Post('verify')
  async verify(@Body() body: { site?: string; config?: Record<string, unknown> }) {
    if (!body.site) throw new BadRequestException('site required');
    const tempId = `verify-${randomUUID()}`;
    try {
      const result = await this.runner.addTask(body.site, body.config || {}, tempId);
      return { ok: true, username: result.name };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      this.providerStorage.deleteStorageFile(tempId);
    }
  }
}
