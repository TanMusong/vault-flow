import { Controller, Post, Get, Delete, Param, UseInterceptors, UploadedFile, BadRequestException, InternalServerErrorException, NotFoundException, Res } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import extract from 'extract-zip';
import { Response } from 'express';
import { config, getLocale, setLocale } from '../config/manager';
import { RegistryService } from '../browser/registry.service';
import { VersionCheckService } from '../provider/version-check.service';
import { StoreService } from '../database/store.service';
import { EventHubService } from '../events/event-hub.service';
import * as installState from '../provider/install-state';

interface MulterFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  destination: string;
  filename: string;
  path: string;
  size: number;
}

@Controller('api/providers')
export class ProvidersController {
  constructor(
    private readonly registry: RegistryService,
    private readonly versionCheck: VersionCheckService,
    private readonly store: StoreService,
    private readonly events: EventHubService,
  ) {}

  @Get('')
  async getList() {
    const providers = this.registry.getAllSites();
    const updates = this.versionCheck.getUpdates();
    return providers.map(p => ({
      ...p,
      update: updates.find(u => u.id === p.id) || null,
      // Persistent install/update state so a page refresh mid-install can
      // restore the progress display instead of resetting it.
      install: installState.getInstallState(p.id),
    }));
  }

  @Get(':id/icon')
  getIcon(@Param('id') id: string, @Res() res: Response) {
    const iconPath = this.registry.getProviderIconPath(id);
    if (!iconPath) {
      throw new NotFoundException(`Provider icon not found: ${id}`);
    }

    const ext = path.extname(iconPath).toLowerCase();
    const contentTypes: Record<string, string> = {
      '.webp': 'image/webp',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
    };
    const contentType = contentTypes[ext] || 'application/octet-stream';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(iconPath).on('error', () => res.destroy()).pipe(res);
  }

  @Get(':id/tasks')
  async getProviderTasks(@Param('id') id: string) {
    const tasks = (await this.store.getTasks()).filter((t: any) => t.site === id);
    return { count: tasks.length, tasks: tasks.map(t => ({ id: t.id, name: t.name })) };
  }

  @Get('updates')
  getUpdates() {
    return this.versionCheck.getUpdates();
  }

  @Post('check-updates')
  async checkUpdates() {
    await this.versionCheck.checkAllProviders();
    return { success: true, updates: this.versionCheck.getUpdates() };
  }

  /**
   * Install a provider from a local zip upload.
   */
  @Post('install')
  @UseInterceptors(FileInterceptor('file'))
  async installFromUpload(@UploadedFile() file: { originalname: string; buffer: Buffer }) {
    if (!file) throw new BadRequestException('No file uploaded');
    if (!file.originalname.endsWith('.zip')) throw new BadRequestException('File must be a .zip');
    await this.installFromZipBuffer(file.buffer);
    this.store.addSystemLog('info', 'Provider installed from zip upload');
    return { success: true };
  }

  /**
   * Install a provider from built-in registry.
   * Fetches version info and downloads zip via server.
   */
  @Post(':id/install')
  async installProvider(@Param('id') id: string) {
    const registered = this.registry.getSite(id);
    if (!registered) {
      throw new NotFoundException(`Provider not found: ${id}`);
    }

    if (registered.installed) {
      throw new BadRequestException(`Provider ${id} is already installed`);
    }

    const versionUrl = registered.manifest.version;
    if (!versionUrl) {
      throw new BadRequestException('No version URL configured for this provider');
    }

    // Persist the in-progress state BEFORE the slow network work: a page
    // refresh right after clicking install must still show the progress UI.
    installState.setInstallState(id, { phase: 'installing', progress: 0, startedAt: new Date().toISOString() });
    try {
      // Fetch version info
      const versionInfo = await this.fetchVersionInfo(versionUrl);
      if (!versionInfo || !versionInfo.url) {
        throw new BadRequestException('Failed to fetch version info');
      }

      // Download and install
      await this.downloadAndInstall(id, versionInfo.url, 'installing');

      this.store.addSystemLog('info', `Provider ${id} installed (v${versionInfo.version})`);

      return { success: true, provider: { id, name: registered.manifest.name, version: versionInfo.version } };
    } catch (err) {
      installState.clearInstallState(id);
      throw err;
    }
  }

  /**
   * Update an installed provider.
   * Checks for updates, downloads new version, and replaces old files.
   */
  @Post(':id/update')
  async updateProvider(@Param('id') id: string) {
    const updateInfo = this.versionCheck.getUpdate(id);
    if (!updateInfo) {
      throw new BadRequestException('No update available');
    }

    // Persist the in-progress state up front — same reason as installProvider.
    installState.setInstallState(id, { phase: 'updating', progress: 0, startedAt: new Date().toISOString() });
    try {
      await this.downloadAndInstall(id, updateInfo.updateUrl, 'updating');
    } catch (err) {
      installState.clearInstallState(id);
      throw err;
    }

    this.versionCheck.clearUpdate(id);
    this.store.addSystemLog('info', `Provider ${id} updated to v${updateInfo.latestVersion}`);

    return { success: true, provider: { id, version: updateInfo.latestVersion } };
  }

  @Delete(':id')
  async deleteProvider(@Param('id') id: string) {
    const registered = this.registry.getSite(id);
    if (!registered) {
      throw new NotFoundException(`Provider not found: ${id}`);
    }

    const tasks = (await this.store.getTasks()).filter((t: any) => t.site === id);
    if (tasks.length > 0) {
      throw new BadRequestException(`Cannot delete provider with ${tasks.length} associated task(s). Please delete the tasks first.`);
    }

    const providerDir = path.join(config.providerDir, id);
    if (fs.existsSync(providerDir)) {
      fs.rmSync(providerDir, { recursive: true, force: true });
    }

    this.registry.removeProvider(id);
    this.versionCheck.clearUpdate(id);

    this.store.addSystemLog('info', `Provider ${id} deleted`);

    return { success: true };
  }

  private async fetchVersionInfo(versionUrl: string | string[]): Promise<{ id: string; version: string; url: string; changes: string[] } | null> {
    const urls = Array.isArray(versionUrl) ? versionUrl : [versionUrl];

    for (const url of urls) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(timeout);

        if (!response.ok) continue;

        const data = await response.json();
        if (data.id && data.version && data.url) {
          return data;
        }
      } catch (_e) {
        continue;
      }
    }
    return null;
  }

  private async downloadAndInstall(id: string, downloadUrl: string, phase: 'installing' | 'updating'): Promise<void> {
    const providerDir = path.join(config.providerDir, id);
    const tmpDir = path.join(os.tmpdir(), `vault-flow-install-${id}-${Date.now()}`);
    const MAX_ZIP_SIZE = 100 * 1024 * 1024; // 100 MB

    // Validate URL scheme
    let parsed: URL;
    try {
      parsed = new URL(downloadUrl);
    } catch {
      throw new BadRequestException('Invalid download URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('Download URL must be http(s)');
    }

    // Persistent so a page refresh mid-install restores the progress UI.
    installState.setInstallState(id, { phase, progress: 0, startedAt: new Date().toISOString() });
    try {
      if (!fs.existsSync(config.providerDir)) {
        fs.mkdirSync(config.providerDir, { recursive: true });
      }

      // Download zip with progress + timeout + size cap
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      let response: globalThis.Response;
      try {
        response = await fetch(downloadUrl, { signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) {
        throw new Error('Failed to download provider');
      }
      const totalBytes = Number(response.headers.get('content-length')) || 0;
      if (totalBytes > MAX_ZIP_SIZE) {
        throw new BadRequestException(`Provider zip too large (${totalBytes} bytes, max ${MAX_ZIP_SIZE})`);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Failed to read response body');

      const chunks: Uint8Array[] = [];
      let receivedBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        receivedBytes += value.length;
        if (receivedBytes > MAX_ZIP_SIZE) {
          throw new BadRequestException('Provider zip exceeds size limit');
        }
        chunks.push(value);
        if (totalBytes > 0) {
          const percent = Math.floor((receivedBytes / totalBytes) * 99);
          this.events.emitProviderProgress(id, percent);
          installState.updateInstallProgress(id, percent);
        }
      }

      const buffer = Buffer.concat(chunks.map(c => Buffer.from(c)));
      const zipPath = path.join(tmpDir, `${id}.zip`);
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(zipPath, buffer);

      // 100% - extracting
      this.events.emitProviderProgress(id, 100);
      installState.updateInstallProgress(id, 100);

      // Extract zip
      await extract(zipPath, { dir: tmpDir });

      // Find provider directory in extracted contents
      const extractedItems = fs.readdirSync(tmpDir);
      let sourceDir = tmpDir;
      if (extractedItems.length === 1) {
        const singleItem = path.join(tmpDir, extractedItems[0]);
        if (fs.statSync(singleItem).isDirectory()) {
          sourceDir = singleItem;
        }
      }

      // Validate manifest
      const manifestPath = path.join(sourceDir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        throw new BadRequestException('manifest.json not found in zip');
      }

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      if (!manifest.id || !manifest.name || !manifest.icon) {
        throw new BadRequestException('manifest.json missing required fields');
      }

      if (manifest.id !== id) {
        throw new BadRequestException(`Provider id mismatch: ${manifest.id} vs ${id}`);
      }

      await this.installExtractedProvider(id, sourceDir);
      this.logger.log(`Provider ${id} installed/updated successfully`);
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new InternalServerErrorException(`Installation failed: ${(err as Error).message}`);
    } finally {
      // Success or failure, the in-progress entry is over — the list's
      // `installed` flag is the persistent truth from here on.
      installState.clearInstallState(id);
      try {
        if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (_e) { /* ignore */ }
    }
  }

  private async installExtractedProvider(id: string, sourceDir: string): Promise<void> {
    const providerDir = path.join(config.providerDir, id);
    const backupDir = providerDir + '.bak';
    if (fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    if (fs.existsSync(providerDir)) {
      fs.renameSync(providerDir, backupDir);
    }
    try {
      fs.cpSync(sourceDir, providerDir, { recursive: true });
      await this.installProviderApi(providerDir);
      await this.registry.reloadProvider(id);
      if (fs.existsSync(backupDir)) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (err) {
      if (fs.existsSync(providerDir)) {
        fs.rmSync(providerDir, { recursive: true, force: true });
      }
      if (fs.existsSync(backupDir)) {
        fs.renameSync(backupDir, providerDir);
      }
      throw err;
    }
  }

  private async installFromZipBuffer(buffer: Buffer): Promise<void> {
    const tmpDir = path.join(os.tmpdir(), `vault-flow-upload-${Date.now()}`);
    try {
      fs.mkdirSync(tmpDir, { recursive: true });
      const zipPath = path.join(tmpDir, 'provider.zip');
      fs.writeFileSync(zipPath, buffer);

      await extract(zipPath, { dir: tmpDir });

      // Find provider directory in extracted contents
      const extractedItems = fs.readdirSync(tmpDir).filter(f => f !== 'provider.zip');
      let sourceDir = tmpDir;
      if (extractedItems.length === 1) {
        const singleItem = path.join(tmpDir, extractedItems[0]);
        if (fs.statSync(singleItem).isDirectory()) {
          sourceDir = singleItem;
        }
      }

      // Validate manifest
      const manifestPath = path.join(sourceDir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        throw new BadRequestException('manifest.json not found in zip');
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      if (!manifest.id || !manifest.name || !manifest.icon) {
        throw new BadRequestException('manifest.json missing required fields');
      }

      await this.installExtractedProvider(manifest.id, sourceDir);
      this.logger.log(`Provider ${manifest.id} installed from zip upload`);
    } finally {
      try {
        if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }

  private async installProviderApi(providerDir: string): Promise<void> {
    const packageJsonPath = path.join(providerDir, 'package.json');
    if (!fs.existsSync(packageJsonPath)) return;

    const { execSync } = require('child_process');
    try {
      execSync('npm install --production --no-bin-links --ignore-scripts', { cwd: providerDir, stdio: 'pipe' });
    } catch (e: any) {
      const stderr = e.stderr?.toString() || '';
      const stdout = e.stdout?.toString() || '';
      this.logger.error(`Failed to install dependencies for provider:\n${stderr || stdout || e.message}`);
    }
  }

  private readonly logger = { log: console.log, error: console.error, warn: console.warn };
}