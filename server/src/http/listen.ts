import type { Express } from 'express';
import type { Server } from 'http';

/** Fixed port or `lo-hi` range (random pick per attempt). */
export function parsePortSpec(spec: string): { fixed?: number; lo: number; hi: number } {
	const range = /^(\d+)\s*-\s*(\d+)$/.exec(spec.trim());
	if (range) {
		const lo = Number(range[1]);
		const hi = Number(range[2]);
		if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi > 65535 || lo > hi) {
			throw new Error(`端口区间非法: ${spec}`);
		}
		return { lo, hi };
	}
	const port = Number(spec);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`端口配置非法: ${spec}`);
	}
	return { fixed: port, lo: port, hi: port };
}

/** Listen on a fixed port, or pick a random one from the range (EADDRINUSE → retry). */
export async function listenOnSpec(app: Express, spec: string, host: string): Promise<{ server: Server; port: number }> {
	const { fixed, lo, hi } = parsePortSpec(spec);
	const attempts = fixed ? 1 : 20;
	let lastError: unknown;
	for (let i = 0; i < attempts; i++) {
		const port = fixed ?? (lo + Math.floor(Math.random() * (hi - lo + 1)));
		try {
			const server = await new Promise<Server>((resolve, reject) => {
				const s = app.listen(port, host, () => {
					s.removeListener('error', reject);
					resolve(s);
				});
				s.once('error', reject);
			});
			return { server, port };
		} catch (err) {
			lastError = err;
			if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || fixed) {
				throw err;
			}
		}
	}
	throw lastError;
}
