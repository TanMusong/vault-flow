/**
 * Download the Electron runtime after install (electron@45 ships no
 * postinstall of its own — its `install-electron` bin must be invoked
 * explicitly). Skipped when:
 *  - electron is absent (production installs omit devDependencies, e.g. the
 *    Docker image), or
 *  - ELECTRON_SKIP_BINARY_DOWNLOAD is set (the image never runs the shell).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD === '1') {
	process.exit(0);
}

const require = createRequire(import.meta.url);
let installJs;
try {
	installJs = require.resolve('electron/install.js');
} catch {
	process.exit(0); // electron not installed (production install)
}
if (!existsSync(installJs)) {
	process.exit(0);
}

const result = spawnSync(process.execPath, [installJs], { stdio: 'inherit' });
process.exit(result.status ?? 1);
