import { contextBridge, ipcRenderer } from 'electron';

// System capabilities only — business data flows over HTTP (see AGENTS.md §3).
contextBridge.exposeInMainWorld('vaultFlow', {
	openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
});
