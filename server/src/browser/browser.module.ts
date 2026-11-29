import { Module } from '@nestjs/common';
import { RunnerService } from './runner.service';
import { RegistryService } from './registry.service';
import { ContextManagerService } from './context-manager.service';

@Module({
  providers: [RunnerService, RegistryService, ContextManagerService],
  exports: [RunnerService, RegistryService, ContextManagerService],
})
export class BrowserModule {}
