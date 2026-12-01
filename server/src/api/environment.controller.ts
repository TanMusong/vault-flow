import { Controller, Get, Post } from '@nestjs/common';
import { getEnvironmentStatus, startEnvironmentDownload } from '../browser/environment';

/**
 * Environment component (Playwright Chromium) status/download endpoints for
 * the desktop app's first-run overlay (AGENTS.md §6). Docker builds ship the
 * browser, so the overlay never appears there.
 */
@Controller('api')
export class EnvironmentController {
  @Get('environment/status')
  getStatus() {
    return getEnvironmentStatus();
  }

  @Post('environment/download')
  download() {
    return startEnvironmentDownload();
  }
}
