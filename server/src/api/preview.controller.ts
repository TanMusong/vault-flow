import { Controller, Get, Param, Res, Req, HttpException, OnModuleInit } from '@nestjs/common';
import { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { StoreService } from '../database/store.service';
import { config } from '../config/manager';
import { getActivePaths } from '../config/paths';
import { FileIndex } from '../db/file-index';

const MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
};

/**
 * Serves downloaded media to the web UI.
 *
 * Two things make this cheap enough to feel instant:
 *  - the download record is fetched by (task_id, post_id) instead of loading and
 *    JSON-parsing every download for the task;
 *  - the file is located through a filename index rather than recursively
 *    scanning the whole download tree on each request.
 *
 * Responses honour HTTP Range so a video can be scrubbed without refetching the
 * entire file.
 */
@Controller('api')
export class PreviewController implements OnModuleInit {
  constructor(private readonly store: StoreService) {}

  /** Populated once; download records only store basenames, never paths. */
  private downloadIndex: Promise<FileIndex> | null = null;
  private readonly providerIndexes = new Map<string, Promise<FileIndex>>();

  /** Warm the index during boot so the first preview is not the slow one. */
  onModuleInit() {
    // With first-run setup pending the download dir is not known yet; the
    // index is then built lazily on the first preview request instead.
    if (getActivePaths()) {
      void this.downloadIndexLazy();
    }
  }

  private downloadIndexLazy(): Promise<FileIndex> {
    if (!this.downloadIndex) {
      const index = new FileIndex([config.downloadDir]);
      this.downloadIndex = index.build().then(() => index);
    }
    return this.downloadIndex;
  }

  private providerIndexLazy(site: string): Promise<FileIndex> {
    let cached = this.providerIndexes.get(site);
    if (!cached) {
      const base = path.join(config.providerDir, site);
      const index = new FileIndex([path.join(base, 'config'), path.join(base, 'config', 'downloads')]);
      cached = index.build().then(() => index);
      this.providerIndexes.set(site, cached);
    }
    return cached;
  }

  @Get('tasks/:id/preview/:postId/:filename')
  async preview(
    @Param('id') taskId: string,
    @Param('postId') postId: string,
    @Param('filename') filename: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const task = await this.store.getTask(taskId);
    if (!task) throw new HttpException('task not found', 404);

    const record = await this.store.getDownloadByPost(taskId, postId);
    if (!record) throw new HttpException('download not found', 404);
    const file = record.files.find(f => f.filename === filename && f.fileStatus === 'success');
    if (!file) throw new HttpException('file not found', 404);

    const filePath = await this.locate(filename, task.site, record.authorId, record.author);
    if (!filePath) throw new HttpException('file not found', 404);

    await this.send(filePath, path.extname(filename), req, res);
  }

  /**
   * Resolve a filename to an absolute path, preferring the in-memory index and
   * only falling back to a directory walk when the file predates the index or
   * was written after it was built. The walk result is fed back into the index
   * so it is only ever slow once per file.
   */
  private async locate(filename: string, site: string, authorId: string, author: string): Promise<string | null> {
    const hint = { authorId, author };

    const main = await this.downloadIndexLazy();
    const fromMain = await main.lookup(filename, hint);
    if (fromMain) return fromMain;

    const provider = await this.providerIndexLazy(site);
    const fromProvider = await provider.lookup(filename, hint);
    if (fromProvider) return fromProvider;

    // Not indexed yet: scan once, then remember the result.
    const scanned = await this.scan(config.downloadDir, filename);
    const fallback = scanned ?? await this.scanProvider(site, filename);
    if (fallback) {
      (scanned ? main : provider).add(fallback);
    }
    return fallback;
  }

  /** Recursive search kept as a correctness fallback; the index is the fast path. */
  private async scan(dir: string, filename: string): Promise<string | null> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile()) {
        if (entry.name === filename) return fullPath;
      } else if (entry.isDirectory()) {
        const found = await this.scan(fullPath, filename);
        if (found) return found;
      }
    }
    return null;
  }

  private async scanProvider(site: string, filename: string): Promise<string | null> {
    const base = path.join(config.providerDir, site);
    for (const subdir of ['config', path.join('config', 'downloads')]) {
      const found = await this.scan(path.join(base, subdir), filename);
      if (found) return found;
    }
    return null;
  }

  /** Stream the file, with Range support so video seeking does not refetch all of it. */
  private async send(filePath: string, ext: string, req: Request, res: Response): Promise<void> {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      throw new HttpException('file not found', 404);
    }

    res.setHeader('Content-Type', MIME_MAP[ext.toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Last-Modified', stat.mtime.toUTCString());

    const range = req.headers.range;
    if (!range) {
      res.setHeader('Content-Length', stat.size);
      res.status(200);
      fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
      return;
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (match[1] === '' && match[2] === '')) {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      throw new HttpException('range not satisfiable', 416);
    }

    // `bytes=-N` means the final N bytes; `bytes=N-` means from N to the end.
    let start: number;
    let end: number;
    if (match[1] === '') {
      const suffix = Number(match[2]);
      start = Math.max(stat.size - suffix, 0);
      end = stat.size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? stat.size - 1 : Number(match[2]);
    }

    if (start > end || start >= stat.size) {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      throw new HttpException('range not satisfiable', 416);
    }
    end = Math.min(end, stat.size - 1);

    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', end - start + 1);
    fs.createReadStream(filePath, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
}
