/**
 * Copy the built web UI into the desktop package layout (desktop/ui/dist).
 * electron-builder ships it next to the compiled main so the embedded server
 * can serve it in SERVE_STATIC mode.
 */
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', '..', 'web', 'dist');
const dest = path.join(here, '..', 'ui', 'dist');

rmSync(dest, { recursive: true, force: true });
mkdirSync(path.dirname(dest), { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`[desktop] copied web UI: ${src} -> ${dest}`);
