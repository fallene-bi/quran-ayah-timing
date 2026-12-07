/** Processus principal Electron : fenêtre, dialogues, worker d'analyse, export, lecture des fichiers locaux */
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { AnalysisResult, AnalyzeOptions, AsrModel, ExportRequest, FixRequest, FixResult, JobProgress, Riwaya, SavedSession, VerifyItem, VerifyRequest, VerseSegment, VideoRequest, WordsRequest } from '../shared/types';
import { renderVideo } from './video';
import { exportVerses } from './exporter';
import { isDownloaded } from './pipeline/asr';
import { setModelsDir } from './pipeline/models';
import { loadQuran } from './pipeline/quran';
import type { WorkerIn, WorkerJob, WorkerOut } from './worker';

const isDev = !app.isPackaged && process.env['ELECTRON_DEV'] === '1';
const root = path.join(__dirname, '..', '..');
const resourcesDir = app.isPackaged ? path.join(process.resourcesPath, 'resources') : path.join(root, 'electron', 'resources');
const cacheDir = path.join(app.getPath('userData'), 'models');
/** Modèles d'IA fournis avec l'application (installateur : ressources ; développement : models/ du projet) */
const modelsDir = app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(root, 'models');
setModelsDir(modelsDir);
// Tests : profil séparé (réglages, session) sans toucher à celui de l'utilisateur ; les modèles restent partagés
if (!app.isPackaged && process.env['QVS_PROFILE']) app.setPath('userData', process.env['QVS_PROFILE']);

// media://local/<chemin encodé> : lecture des fichiers audio choisis (avec Range pour se déplacer)
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } },
]);

let win: BrowserWindow | null = null;
let worker: Worker | null = null;
const pending = new Map<string, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();
const sessionFile = path.join(app.getPath('userData'), 'session.json');

function sendProgress(p: JobProgress) {
  win?.webContents.send('progress', p);
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { resourcesDir, cacheDir, modelsDir } });
  worker.on('message', (msg: WorkerOut) => {
    if (msg.type === 'progress') {
      const { type: _t, key: _k, ...p } = msg;
      sendProgress(p);
    }
    else {
      const job = pending.get(msg.key);
      pending.delete(msg.key);
      if (msg.type === 'result') job?.resolve(msg.result);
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

/** Envoie une tâche au worker ; la clé `${type}:${id}` permet de l'annuler */
function runJob<T>(job: WorkerJob): Promise<T> {
  const key = `${job.kind}:${job.id}`;
  return new Promise<T>((resolve, reject) => {
    pending.set(key, { resolve: resolve as (r: unknown) => void, reject });
    getWorker().postMessage({ type: 'job', key, job } satisfies WorkerIn);
  });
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

/**
 * Sert un fichier audio local au lecteur, avec les requêtes par plage (Range) nécessaires pour se
 * déplacer dans le fichier, et un type audio forcé pour les extensions que Windows prend pour de la
 * vidéo (.mpeg…).
 */
function serveMedia(file: string, range: string | null): Response {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return new Response('Fichier introuvable', { status: 404 });
  }
  const ext = path.extname(file).slice(1).toLowerCase();
  const headers = new Headers({ 'Content-Type': AUDIO_TYPES[ext] ?? `audio/${ext || 'mpeg'}`, 'Accept-Ranges': 'bytes' });
  const m = range ? /bytes=(\d*)-(\d*)/.exec(range) : null;
  if (!m || (!m[1] && !m[2])) {
    headers.set('Content-Length', String(size));
    return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { status: 200, headers });
  }
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  end = Math.min(end, size - 1);
  if (start > end || start >= size) {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  start = Math.max(0, start);
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream, { status: 206, headers });
}

/** Type annoncé au lecteur pour les extensions mal reconnues par le système */
const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg', mpeg: 'audio/mpeg', mpga: 'audio/mpeg', mp2: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  oga: 'audio/ogg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', webm: 'audio/webm', weba: 'audio/webm', mkv: 'audio/x-matroska', mka: 'audio/x-matroska',
};

/** Dernier dossier où des récitations ont été choisies (rouvert au prochain choix) */
let lastAudioDir: string | undefined;

const AUDIO = ['mp3', 'mpeg', 'mpga', 'mp2', 'wav', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aif', 'aiff', 'caf', 'webm', 'weba', 'mp4', 'mkv', 'mka', 'amr', '3gp'];

/** Fichiers audio d'un dossier et de ses sous-dossiers (3 niveaux), triés par nom */
function listAudio(dir: string, depth = 0): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 3) out.push(...listAudio(p, depth + 1));
    else if (e.isFile() && AUDIO.includes(path.extname(e.name).slice(1).toLowerCase())) out.push(p);
  }
  return out;
}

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
  ipcMain.handle('pick-audio-folder', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choisir un dossier de récitations', defaultPath: lastAudioDir ?? app.getPath('music'), properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return [];
    lastAudioDir = r.filePaths[0];
    return listAudio(r.filePaths[0]);
  });
  ipcMain.handle('quran-meta', () => loadQuran(resourcesDir).meta);
  ipcMain.handle('verse-text', (_e, surah: number, ayah: number, riwaya: Riwaya = 'hafs') => loadQuran(resourcesDir, riwaya).display(surah, ayah));
  ipcMain.handle('default-out-dir', () => path.join(app.getPath('music'), 'Versets'));
  ipcMain.handle('model-status', () => (['base', 'tiny'] as AsrModel[]).map((model) => ({ model, downloaded: isDownloaded(model, cacheDir) })));
  ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p));
  ipcMain.handle('analyze', (_e, id: string, file: string, options: AnalyzeOptions) => runJob<AnalysisResult>({ kind: 'analyze', id, path: file, options }));
  ipcMain.handle('words', (_e, request: WordsRequest) => runJob<VerseSegment[]>({ kind: 'words', id: request.id, request }));
  ipcMain.handle('verify', (_e, request: VerifyRequest) => runJob<VerifyItem[]>({ kind: 'verify', id: request.id, request }));
  ipcMain.handle('fix', (_e, request: FixRequest) => runJob<FixResult>({ kind: 'fix', id: request.id, request }));
  ipcMain.handle('render-video', (_e, request: VideoRequest) => renderVideo(request));
  ipcMain.handle('cancel', (_e, id: string) => {
    for (const kind of ['analyze', 'words', 'verify', 'fix']) worker?.postMessage({ type: 'cancel', key: `${kind}:${id}` } satisfies WorkerIn);
  });
  ipcMain.handle('file-exists', (_e, p: string) => fs.existsSync(p));
  ipcMain.handle('save-session', (_e, session: SavedSession) => {
    // Écriture atomique : un arrêt brutal ne laisse jamais un fichier à moitié écrit
    const tmp = `${sessionFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(session));
    fs.renameSync(tmp, sessionFile);
  });
  ipcMain.handle('load-session', () => {
    try {
      return JSON.parse(fs.readFileSync(sessionFile, 'utf8')) as SavedSession;
    } catch {
      return null;
    }
  });
  ipcMain.handle('export', (_e, req: ExportRequest) =>
    exportVerses(req, loadQuran(resourcesDir).meta, (progress, message, extra) => sendProgress({ id: req.id, stage: 'export', progress, message, ...extra })),
  );
}

app.whenReady().then(() => {
  protocol.handle('media', (request) => serveMedia(decodeURIComponent(new URL(request.url).pathname.slice(1)), request.headers.get('range')));
  registerIpc();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  void worker?.terminate();
  if (process.platform !== 'darwin') app.quit();
});
