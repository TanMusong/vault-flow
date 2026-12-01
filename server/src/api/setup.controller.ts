import { Body, Controller, Get, HttpException, Post } from '@nestjs/common';
import { getSetupState, applySetup } from '../config/setup';

/**
 * First-run path setup API. Reachable before the rest of the API is ready
 * (see the 503 gate whitelist in main.ts) so the wizard can run on a fresh
 * install; once setup is done further POSTs are rejected.
 */
@Controller('api')
export class SetupController {
  @Get('setup')
  getSetup() {
    return getSetupState();
  }

  @Post('setup')
  postSetup(@Body() body: { dataDir?: unknown; providerDir?: unknown; downloadDir?: unknown }) {
    try {
      applySetup({
        dataDir: typeof body?.dataDir === 'string' ? body.dataDir : '',
        providerDir: typeof body?.providerDir === 'string' ? body.providerDir : '',
        downloadDir: typeof body?.downloadDir === 'string' ? body.downloadDir : '',
      });
      return { ok: true };
    } catch (err) {
      throw new HttpException((err as Error).message, 400);
    }
  }
}
