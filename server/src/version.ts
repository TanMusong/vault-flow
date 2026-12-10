import fs from 'fs';
import path from 'path';

/**
 * The released app version.
 *
 * Releases stamp the version on the app's own manifest — the repo root
 * `package.json` (bumped by the release commit) in dev/Docker, and the desktop
 * app manifest inside the packaged zip (electron-builder's
 * `--config.extraMetadata.version`). Nested workspace packages such as
 * `@vault-flow/server` are never bumped, so the resolver walks up past them to
 * the first manifest that IS the app. `APP_VERSION` overrides everything
 * (containers/CI).
 */
let cached: string | null = null;

export function getAppVersion(): string {
	if (cached) return cached;
	if (process.env.APP_VERSION) {
		cached = process.env.APP_VERSION;
		return cached;
	}
	let dir = __dirname;
	for (let i = 0; i < 8; i++) {
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
			if (pkg.name === 'vault-flow' || pkg.name === '@vault-flow/desktop') {
				cached = String(pkg.version || '0.0.0');
				return cached;
			}
		} catch { /* keep walking */ }
		dir = path.dirname(dir);
	}
	cached = '0.0.0';
	return cached;
}
