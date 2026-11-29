import { Injectable } from '@nestjs/common';
import { getBrowserContext, saveBrowserStates, removeBrowserContext, shutdownBrowser } from './context-manager';

@Injectable()
export class ContextManagerService {
  getBrowserContext = getBrowserContext;
  saveBrowserStates = saveBrowserStates;
  removeBrowserContext = removeBrowserContext;
  shutdownBrowser = shutdownBrowser;
}
