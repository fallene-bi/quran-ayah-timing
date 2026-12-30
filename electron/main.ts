/** Processus principal Electron : fenêtre, dialogues, worker d'analyse, export, lecture des fichiers locaux */
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import path from 'node:path';
import type { JobProgress } from '../shared/types';
import { AUDIO, createEngine, dataDir, listAudio, serveMedia } from './backend';
import { setModelsDir } from './pipeline/models';

const isDev = !app.isPackaged && process.env['ELECTRON_DEV'] === '1';
const root = path.join(__dirname, '..', '..');
app.setPath('userData', dataDir(app.getPath('appData')));
const resourcesDir = app.isPackaged
  ? path.join(process.resourcesPath, 'resources')
  : path.join(root, 'electron', 'resources');
const cacheDir = path.join(app.getPath('userData'), 'models');
// Tests : profil séparé (réglages, session) sans toucher à celui de l'utilisateur ; les modèles restent partagés
if (!app.isPackaged && process.env['QVS_PROFILE']) app.setPath('userData', process.env['QVS_PROFILE']);
/** Modèles d'IA fournis avec l'application (installateur : ressources ; développement : models/ du projet) */
const modelsDir = app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(root, 'models');
setModelsDir(modelsDir);

// media://local/<chemin encodé> : lecture des fichiers audio choisis (avec Range pour se déplacer)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true },
  },
]);

let win: BrowserWindow | null = null;
const engine = createEngine(
  { resourcesDir, cacheDir, modelsDir, sessionFile: path.join(app.getPath('userData'), 'session.json') },
  (p: JobProgress) => win?.webContents.send('progress', p),
);

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    title: 'Horodatage des versets',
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

function registerIpc() {
  ipcMain.handle('pick-files', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choisir des récitations (MP3, WAV, M4A…)',
      defaultPath: lastAudioDir ?? app.getPath('music'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Audio', extensions: AUDIO },
        { name: 'Tous les fichiers', extensions: ['*'] },
      ],
    });
    if (!r.canceled && r.filePaths[0]) lastAudioDir = path.dirname(r.filePaths[0]);
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Dossier où enregistrer les versets découpés',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pick-audio-folder', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choisir un dossier de récitations',
      defaultPath: lastAudioDir ?? app.getPath('music'),
      properties: ['openDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return [];
    lastAudioDir = r.filePaths[0];
    return listAudio(r.filePaths[0]);
  });
  ipcMain.handle('default-out-dir', () => path.join(app.getPath('music'), 'Versets'));
  ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p));
  for (const [name, call] of Object.entries(engine.calls))
    ipcMain.handle(name, (_e, ...args: unknown[]) => (call as (...a: unknown[]) => unknown)(...args));
}

void app.whenReady().then(() => {
  protocol.handle('media', (request) =>
    serveMedia(decodeURIComponent(new URL(request.url).pathname.slice(1)), request.headers.get('range')),
  );
  registerIpc();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  engine.stop();
  if (process.platform !== 'darwin') app.quit();
});
