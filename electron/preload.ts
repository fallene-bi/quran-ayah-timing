/** Pont sécurisé entre l'interface et Electron : window.splitter */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { JobProgress, SplitterApi } from '../shared/types';

const api: SplitterApi = {
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickAudioFolder: () => ipcRenderer.invoke('pick-audio-folder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  mediaUrl: (p) => `media://local/${encodeURIComponent(p)}`,
  quranMeta: () => ipcRenderer.invoke('quran-meta'),
  verseText: (surah, ayah, riwaya) => ipcRenderer.invoke('verse-text', surah, ayah, riwaya),
  analyze: (id, p, options) => ipcRenderer.invoke('analyze', id, p, options),
  cancel: (id) => ipcRenderer.invoke('cancel', id),
  exportVerses: (request) => ipcRenderer.invoke('export', request),
  verify: (request) => ipcRenderer.invoke('verify', request),
  computeWords: (request) => ipcRenderer.invoke('words', request),
  fix: (request) => ipcRenderer.invoke('fix', request),
  renderVideo: (request) => ipcRenderer.invoke('render-video', request),
  saveSession: (session) => ipcRenderer.invoke('save-session', session),
  loadSession: () => ipcRenderer.invoke('load-session'),
  fileExists: (p) => ipcRenderer.invoke('file-exists', p),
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
