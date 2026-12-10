import { Controller, Get, Put, Body } from '@nestjs/common';
import { config, getLocale, setLocale } from '../config/manager';
import { CoreVersionCheckService } from '../provider/core-version-check.service';

const APP_VERSION = require('../../package.json').version;

/**
 * Single source for "what is this app / how is it configured / is there an
 * update" — replaces the old /info + /global + /version trio.
 */
@Controller('api')
export class MetaController {
  constructor(private readonly coreVersionCheck: CoreVersionCheckService) {}

  @Get('meta')
  async getMeta() {
    return {
      version: APP_VERSION,
      locale: getLocale(),
      paths: {
        downloadDir: config.downloadDir,
        dataDir: config.databaseDir,
        providerDir: config.providerDir,
      },
      maxRunningTasks: config.maxRunningTasks,
      maxConcurrentDownloads: config.maxConcurrentDownloads,
      // Awaited explicitly: a nested Promise would serialize to {}.
      update: await this.coreVersionCheck.getVersionInfoWithCheck(),
    };
  }

  @Put('meta')
  setMeta(@Body() body: { locale?: string }) {
    if (body.locale) {
      setLocale(body.locale);
    }
    return { locale: getLocale() };
  }
}
