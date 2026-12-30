/**
 * Serveur local : la même application dans le navigateur, sans Electron. Le moteur (modèles, ffmpeg,
 * export) tourne sur l'ordinateur ; l'interface (www/) est servie sur http://127.0.0.1:<port>.
 * npm run web  (variables : PORT, QVS_NO_OPEN=1 pour ne pas ouvrir le navigateur, QVS_PROFILE)
 *
 * Sécurité : écoute seulement sur 127.0.0.1 ; l'en-tête Host est contrôlé (contre le « DNS rebinding ») ;
 * chaque appel porte un jeton tiré au lancement, que seule la page servie ici connaît.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { JobProgress } from '../shared/types';
import { AUDIO, createEngine, serveMedia } from './backend';
import { setModelsDir } from './pipeline/models';

const root = path.join(__dirname, '..', '..');
const www = path.join(root, 'www');
/** Même dossier de données que l'application de bureau (modèles en cache partagés) */
const appData =
  process.env['APPDATA'] ??
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : (process.env['XDG_CONFIG_HOME'] ?? path.join(os.homedir(), '.config')));
const shared = path.join(appData, 'quran-verse-splitter');
const userData = process.env['QVS_PROFILE'] ?? shared;
const resourcesDir = path.join(root, 'electron', 'resources');
const modelsDir = path.join(root, 'models');
const uploads = path.join(userData, 'uploads');
setModelsDir(modelsDir);

const port = Number(process.env['PORT'] ?? 5178);
const token = randomBytes(18).toString('hex');
const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

/** Pages ouvertes qui suivent l'avancement (Server-Sent Events) */
const listeners = new Set<http.ServerResponse>();
const engine = createEngine(
  {
    resourcesDir,
    cacheDir: path.join(shared, 'models'),
    modelsDir,
    sessionFile: path.join(userData, 'session-web.json'),
  },
  (p: JobProgress) => {
    const line = `data: ${JSON.stringify(p)}\n\n`;
    for (const res of listeners) res.write(line);
  },
);

/** Ouvre un dossier dans l'explorateur du système */
function openPath(p: string) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['explorer', [p]]
      : process.platform === 'darwin'
        ? ['open', [p]]
        : ['xdg-open', [p]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
}

/** Appels propres au navigateur ; les autres viennent du moteur commun */
const calls: Record<string, (...args: never[]) => unknown> = {
  ...engine.calls,
  'default-out-dir': () => path.join(os.homedir(), 'Music', 'Versets'),
  'open-path': (p: string) => {
    if (fs.existsSync(p)) openPath(p);
  },
};

const STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function serveStatic(url: URL, res: http.ServerResponse) {
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.resolve(www, rel);
  if (!file.startsWith(www + path.sep) && file !== www) return sendJson(res, 403, { error: 'Interdit' });
  const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(www, 'index.html');
  if (target.endsWith('index.html')) {
    // Le jeton n'est donné qu'à la page servie ici (balise meta : permise par la politique de sécurité de la page, illisible depuis un autre site)
    const html = fs
      .readFileSync(target, 'utf8')
      .replace('</head>', `<meta name="qvs-token" content="${token}"></head>`);
    res.writeHead(200, { 'Content-Type': STATIC_TYPES['.html'], 'Cache-Control': 'no-store' });
    return res.end(html);
  }
  res.writeHead(200, { 'Content-Type': STATIC_TYPES[path.extname(target)] ?? 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
}

/** Fichier déposé dans la page : copié dans le dossier de travail, nom stable (même fichier = même chemin) */
async function upload(url: URL, req: http.IncomingMessage, res: http.ServerResponse) {
  const name = path.basename(url.searchParams.get('name') ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'audio';
  const size = Number(url.searchParams.get('size') ?? 0);
  const stamp = Number(url.searchParams.get('mtime') ?? 0);
  if (!AUDIO.includes(path.extname(name).slice(1).toLowerCase()) && url.searchParams.get('any') !== '1')
    return sendJson(res, 415, { error: 'Pas un fichier audio' });
  const dir = path.join(uploads, `${size.toString(36)}-${stamp.toString(36)}`);
  const file = path.join(dir, name);
  if (fs.existsSync(file) && fs.statSync(file).size === size) {
    req.resume();
    return sendJson(res, 200, { path: file });
  }
  fs.mkdirSync(dir, { recursive: true });
  await pipeline(req, fs.createWriteStream(file));
  sendJson(res, 200, { path: file });
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const c of req) parts.push(c as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

const server = http.createServer((req, res) => {
  void (async () => {
    if (!allowedHosts.has(req.headers.host ?? '')) return sendJson(res, 403, { error: 'Hôte refusé' });
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const authorized = req.headers['x-qvs-token'] === token || url.searchParams.get('t') === token;
    try {
      if (url.pathname.startsWith('/api/') || url.pathname === '/media') {
        if (!authorized) return sendJson(res, 401, { error: 'Jeton manquant' });
        if (url.pathname === '/media') {
          const r = serveMedia(url.searchParams.get('p') ?? '', req.headers.range ?? null);
          res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
          if (r.body) await pipeline(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream), res);
          else res.end(await r.text());
          return;
        }
        if (url.pathname === '/api/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store',
            Connection: 'keep-alive',
          });
          res.write(': ok\n\n');
          listeners.add(res);
          req.on('close', () => listeners.delete(res));
          return;
        }
        if (url.pathname === '/api/upload' && req.method === 'PUT') return await upload(url, req, res);
        const name = url.pathname.slice(5);
        const call = calls[name];
        if (!call || req.method !== 'POST') return sendJson(res, 404, { error: `Appel inconnu : ${name}` });
        const args = JSON.parse((await readBody(req)) || '[]') as unknown[];
        const result = await (call as (...a: unknown[]) => unknown)(...args);
        return sendJson(res, 200, { result: result ?? null });
      }
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Méthode refusée' });
      serveStatic(url, res);
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  })();
});

if (!fs.existsSync(path.join(www, 'index.html'))) {
  console.error('Interface absente : lancez d’abord « npm run build » (ou « npm run web », qui le fait).');
  process.exit(1);
}

server.listen(port, '127.0.0.1', () => {
  const address = `http://127.0.0.1:${port}/`;
  console.log(`Découpeur de versets : ${address}  (Ctrl+C pour arrêter)`);
  if (process.env['QVS_NO_OPEN'] !== '1') {
    const [cmd, args] =
      process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', address]]
        : process.platform === 'darwin'
          ? ['open', [address]]
          : ['xdg-open', [address]];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  }
});

const stop = () => {
  engine.stop();
  server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
