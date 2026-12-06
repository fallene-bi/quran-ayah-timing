/** Pont sécurisé entre l'interface et Electron : window.splitter */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { JobProgress, SplitterApi } from '../shared/types';

const api: SplitterApi = {
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  mediaUrl: (p) => `media://local/${encodeURIComponent(p)}`,
  quranMeta: () => ipcRenderer.invoke('quran-meta'),
  verseText: (surah, ayah) => ipcRenderer.invoke('verse-text', surah, ayah),
  analyze: (id, p, options) => ipcRenderer.invoke('analyze', id, p, options),
  cancel: (id) => ipcRenderer.invoke('cancel', id),
  exportVerses: (request) => ipcRenderer.invoke('export', request),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  modelStatus: () => ipcRenderer.invoke('model-status'),
  defaultOutDir: () => ipcRenderer.invoke('default-out-dir'),
  onProgress: (callback) => {
    const listener = (_e: unknown, p: JobProgress) => callback(p);
    ipcRenderer.on('progress', listener);
    return () => ipcRenderer.removeListener('progress', listener);
  },
};

contextBridge.exposeInMainWorld('splitter', api);
