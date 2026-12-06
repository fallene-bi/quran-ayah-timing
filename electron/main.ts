/** Processus principal Electron : fenêtre, dialogues, worker d'analyse, export, lecture des fichiers locaux */
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { AnalysisResult, AnalyzeOptions, AsrModel, ExportRequest, JobProgress } from '../shared/types';
import { exportVerses } from './exporter';
import { isDownloaded } from './pipeline/asr';
import { loadQuran } from './pipeline/quran';
import type { WorkerIn, WorkerOut } from './worker';

const isDev = !app.isPackaged && process.env['ELECTRON_DEV'] === '1';
const root = path.join(__dirname, '..', '..');
const resourcesDir = app.isPackaged ? path.join(process.resourcesPath, 'resources') : path.join(root, 'electron', 'resources');
const cacheDir = path.join(app.getPath('userData'), 'models');

// media://local/<chemin encodé> : lecture des fichiers audio choisis (avec Range pour se déplacer)
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } },
]);

let win: BrowserWindow | null = null;
let worker: Worker | null = null;
const pending = new Map<string, { resolve: (r: AnalysisResult) => void; reject: (e: Error) => void }>();

function sendProgress(p: JobProgress) {
  win?.webContents.send('progress', p);
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { resourcesDir, cacheDir } });
  worker.on('message', (msg: WorkerOut) => {
    if (msg.type === 'progress') sendProgress(msg);
    else {
      const job = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'result') job?.resolve(msg.result as AnalysisResult);
      else job?.reject(new Error(msg.message));
    }
  });
  worker.on('error', (e: Error) => {
    pending.forEach((job) => job.reject(e));
    pending.clear();
    worker = null;
  });
  return worker;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    title: 'Découpeur de versets',
    backgroundColor: '#f6f4ef',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  if (isDev) void win.loadURL('http://localhost:4200');
  else void win.loadFile(path.join(root, 'www', 'index.html'));
  // Liens externes dans le navigateur, jamais dans la fenêtre
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => (win = null));
}

/** Dernier dossier où des récitations ont été choisies (rouvert au prochain choix) */
let lastAudioDir: string | undefined;

const AUDIO = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wma', 'webm', 'mp4', 'mkv', 'amr', '3gp'];

function registerIpc() {
  ipcMain.handle('pick-files', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choisir des récitations (MP3, WAV, M4A…)',
      defaultPath: lastAudioDir ?? app.getPath('music'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: AUDIO }, { name: 'Tous les fichiers', extensions: ['*'] }],
    });
    if (!r.canceled && r.filePaths[0]) lastAudioDir = path.dirname(r.filePaths[0]);
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Dossier où enregistrer les versets découpés', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('quran-meta', () => loadQuran(resourcesDir).meta);
  ipcMain.handle('verse-text', (_e, surah: number, ayah: number) => loadQuran(resourcesDir).display(surah, ayah));
  ipcMain.handle('default-out-dir', () => path.join(app.getPath('music'), 'Versets'));
  ipcMain.handle('model-status', () => (['base', 'tiny'] as AsrModel[]).map((model) => ({ model, downloaded: isDownloaded(model, cacheDir) })));
  ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p));
  ipcMain.handle('analyze', (_e, id: string, file: string, options: AnalyzeOptions) => {
    return new Promise<AnalysisResult>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      getWorker().postMessage({ type: 'analyze', id, path: file, options } satisfies WorkerIn);
    });
  });
  ipcMain.handle('cancel', (_e, id: string) => {
    worker?.postMessage({ type: 'cancel', id } satisfies WorkerIn);
  });
  ipcMain.handle('export', (_e, req: ExportRequest) =>
    exportVerses(req, loadQuran(resourcesDir).meta, (progress, message) => sendProgress({ id: req.id, stage: 'export', progress, message })),
  );
}

app.whenReady().then(() => {
  protocol.handle('media', (request) => {
    const file = decodeURIComponent(new URL(request.url).pathname.slice(1));
    return net.fetch(pathToFileURL(file).href, { headers: request.headers });
  });
  registerIpc();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  void worker?.terminate();
  if (process.platform !== 'darwin') app.quit();
});
