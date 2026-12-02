import { app, BrowserWindow, ipcMain, Menu, shell, Tray, nativeImage } from 'electron';
import path from 'node:path';
import { startServer, stopServer, type RunningServer } from '@vault-flow/server';

/**
 * Desktop shell: window, tray and application lifecycle only — no business
 * logic. The NestJS server runs embedded in this main process and the window
 * talks to it over HTTP like any other client (see AGENTS.md §3).
 */

const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let server: RunningServer | null = null;
let quitting = false;

function resolveStaticDir(): string {
	// Packaged: ui/dist next to the compiled main (copied by scripts/copy-ui.mjs).
	// Dev: the workspace web build output.
	return isDev
		? path.join(__dirname, '..', '..', 'web', 'dist')
		: path.join(__dirname, '..', 'ui', 'dist');
}

/**
 * Portable install root: the directory the app was unpacked to (where the
 * executable lives) — data/ and providers/ are created next to it. In dev
 * (electron .) there is no unpacked product, so the workspace root plays the
 * role of the install root.
 */
function resolveInstallRoot(): string {
	return isDev
		? path.join(__dirname, '..', '..')
		: path.dirname(process.execPath);
}

async function createWindow(): Promise<void> {
	mainWindow = new BrowserWindow({
		width: 1280,
		height: 800,
		minWidth: 960,
		minHeight: 600,
		title: 'Vault Flow',
		autoHideMenuBar: true,
		icon: path.join(__dirname, '..', 'assets', 'icon.png'),
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});

	// Desktop mode token gate: only this URL (and the cookie it seeds) reaches
	// the API; a browser pointed at the port directly gets 403.
	const port = server?.port;
	const token = server?.token;
	await mainWindow.loadURL(`http://127.0.0.1:${port}/?token=${token}`);

	// Closing the window hides to the tray instead of quitting: download tasks
	// keep running in the background.
	mainWindow.on('close', (event) => {
		if (!quitting) {
			event.preventDefault();
			mainWindow?.hide();
		}
	});
	mainWindow.on('closed', () => {
		mainWindow = null;
	});
}

function createTray(): void {
	const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png'));
	tray = new Tray(icon);
	tray.setToolTip('Vault Flow');
	tray.setContextMenu(
		Menu.buildFromTemplate([
			{
				label: '显示主窗口',
				click: () => {
					mainWindow?.show();
					mainWindow?.focus();
				},
			},
			{ type: 'separator' },
			{
				label: '退出',
				click: () => {
					quitting = true;
					app.quit();
				},
			},
		]),
	);
	tray.on('click', () => {
		mainWindow?.show();
		mainWindow?.focus();
	});
}

app.whenReady().then(async () => {
	// Random loopback port in a safe range + per-launch token (see AGENTS.md §5).
	server = await startServer({
		desktop: true,
		staticDir: resolveStaticDir(),
		port: '40000-40999',
		installRoot: resolveInstallRoot(),
		// The OS Downloads folder (Windows known folders / macOS / Linux XDG),
		// so the first-run wizard defaults to the system download location.
		suggestedDownloadDir: app.getPath('downloads'),
	});

	// The only IPC channel: open external links in the system browser.
	ipcMain.handle('shell:openExternal', (_event, url: string) => {
		if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
			return shell.openExternal(url);
		}
	});

	createTray();
	await createWindow();

	app.on('activate', () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			void createWindow();
		}
	});
});

// Keep the app alive (tray-resident) when all windows are closed.
app.on('window-all-closed', () => {
	// Exit only via the tray menu or before-quit below.
});

app.on('before-quit', (event) => {
	if (quitting) return;
	event.preventDefault();
	quitting = true;
	// Bound the close so a stalled server teardown can never block quitting.
	const forceQuit = setTimeout(() => app.quit(), 5000);
	void stopServer().finally(() => {
		clearTimeout(forceQuit);
		app.quit();
	});
});
