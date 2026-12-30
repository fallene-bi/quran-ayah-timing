/**
 * Partie commune à l'application de bureau (main.ts, Electron) et au serveur local pour le navigateur
 * (server.ts, Node seul) : worker d'analyse, appels du moteur, lecture des fichiers audio par plages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import type {
  AnalysisResult,
  AnalyzeOptions,
  AsrModel,
  ExportRequest,
  FixRequest,
  FixResult,
  JobProgress,
  Riwaya,
  SavedSession,
  VerifyItem,
  VerifyRequest,
  VerseSegment,
  WordsRequest,
} from '../shared/types';
import { exportVerses } from './exporter';
import { isDownloaded } from './pipeline/asr';
import { loadQuran } from './pipeline/quran';
import type { WorkerIn, WorkerJob, WorkerOut } from './worker';

export interface EngineDirs {
  resourcesDir: string;
  cacheDir: string;
  modelsDir: string;
  /** Fichier de session (fichiers ouverts, analyses, retouches) */
  sessionFile: string;
}

/**
 * Dossier de données de l'application dans `appData` (modèles en cache, session, fichiers envoyés).
 * Au premier lancement sous le nouveau nom, celui de l'ancien nom (« quran-verse-splitter ») est repris
 * tel quel ; s'il est occupé (ancienne version encore ouverte), il est utilisé sans être déplacé.
 */
export function dataDir(appData: string): string {
  const dir = path.join(appData, 'quran-ayah-timing');
  const old = path.join(appData, 'quran-verse-splitter');
  if (!fs.existsSync(dir) && fs.existsSync(old)) {
    try {
      fs.renameSync(old, dir);
    } catch {
      return old;
    }
  }
  return dir;
}

/** Extensions audio reconnues (choix de dossier, dépôt de fichiers) */
export const AUDIO = [
  'mp3',
  'mpeg',
  'mpga',
  'mp2',
  'wav',
  'm4a',
  'm4b',
  'aac',
  'ogg',
  'oga',
  'opus',
  'flac',
  'wma',
  'aif',
  'aiff',
  'caf',
  'webm',
  'weba',
  'mp4',
  'mkv',
  'mka',
  'amr',
  '3gp',
];

/** Fichiers audio d'un dossier et de ses sous-dossiers (3 niveaux), triés par nom */
export function listAudio(dir: string, depth = 0): string[] {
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

/** Type annoncé au lecteur pour les extensions mal reconnues par le système */
const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  mpga: 'audio/mpeg',
  mp2: 'audio/mpeg',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'audio/webm',
  weba: 'audio/webm',
  mkv: 'audio/x-matroska',
  mka: 'audio/x-matroska',
};

/**
 * Sert un fichier audio local au lecteur, avec les requêtes par plage (Range) nécessaires pour se
 * déplacer dans le fichier, et un type audio forcé pour les extensions que Windows prend pour de la
 * vidéo (.mpeg…).
 */
export function serveMedia(file: string, range: string | null): Response {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return new Response('Fichier introuvable', { status: 404 });
  }
  const ext = path.extname(file).slice(1).toLowerCase();
  const headers = new Headers({
    'Content-Type': AUDIO_TYPES[ext] ?? `audio/${ext || 'mpeg'}`,
    'Accept-Ranges': 'bytes',
  });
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
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream, {
    status: 206,
    headers,
  });
}

/**
 * Moteur : worker de calcul (gardé entre les tâches) et appels communs aux deux interfaces.
 * Les appels propres à chaque interface (dialogues, ouverture d'un dossier) restent chez l'appelant.
 */
export function createEngine(dirs: EngineDirs, onProgress: (p: JobProgress) => void) {
  let worker: Worker | null = null;
  const pending = new Map<string, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();

  function getWorker(): Worker {
    if (worker) return worker;
    const w = new Worker(path.join(__dirname, 'worker.js'), {
      workerData: { resourcesDir: dirs.resourcesDir, cacheDir: dirs.cacheDir, modelsDir: dirs.modelsDir },
    });
    w.on('message', (msg: WorkerOut) => {
      if (msg.type === 'progress') {
        const { type: _t, key: _k, ...p } = msg;
        onProgress(p);
      } else {
        const job = pending.get(msg.key);
        pending.delete(msg.key);
        if (msg.type === 'result') job?.resolve(msg.result);
        else job?.reject(new Error(msg.message));
      }
    });
    w.on('error', (e: Error) => {
      pending.forEach((job) => job.reject(e));
      pending.clear();
      worker = null;
    });
    worker = w;
    return w;
  }

  /** Envoie une tâche au worker ; la clé `${type}:${id}` permet de l'annuler */
  function runJob<T>(job: WorkerJob): Promise<T> {
    const key = `${job.kind}:${job.id}`;
    return new Promise<T>((resolve, reject) => {
      pending.set(key, { resolve: resolve as (r: unknown) => void, reject });
      getWorker().postMessage({ type: 'job', key, job } satisfies WorkerIn);
    });
  }

  /** Appels du moteur, par nom (les mêmes noms que les canaux IPC d'Electron) */
  const calls: Record<string, (...args: never[]) => unknown> = {
    'quran-meta': () => loadQuran(dirs.resourcesDir).meta,
    'verse-text': (surah: number, ayah: number, riwaya: Riwaya = 'hafs') =>
      loadQuran(dirs.resourcesDir, riwaya).display(surah, ayah),
    'model-status': () =>
      (['base', 'tiny'] as AsrModel[]).map((model) => ({ model, downloaded: isDownloaded(model, dirs.cacheDir) })),
    analyze: (id: string, file: string, options: AnalyzeOptions) =>
      runJob<AnalysisResult>({ kind: 'analyze', id, path: file, options }),
    words: (request: WordsRequest) => runJob<VerseSegment[]>({ kind: 'words', id: request.id, request }),
    verify: (request: VerifyRequest) => runJob<VerifyItem[]>({ kind: 'verify', id: request.id, request }),
    fix: (request: FixRequest) => runJob<FixResult>({ kind: 'fix', id: request.id, request }),
    cancel: (id: string) => {
      for (const kind of ['analyze', 'words', 'verify', 'fix'])
        worker?.postMessage({ type: 'cancel', key: `${kind}:${id}` } satisfies WorkerIn);
    },
    'file-exists': (p: string) => fs.existsSync(p),
    'save-session': (session: SavedSession) => {
      // Écriture atomique : un arrêt brutal ne laisse jamais un fichier à moitié écrit
      fs.mkdirSync(path.dirname(dirs.sessionFile), { recursive: true });
      const tmp = `${dirs.sessionFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(session));
      fs.renameSync(tmp, dirs.sessionFile);
    },
    'load-session': () => {
      try {
        return JSON.parse(fs.readFileSync(dirs.sessionFile, 'utf8')) as SavedSession;
      } catch {
        return null;
      }
    },
    export: (req: ExportRequest) =>
      exportVerses(req, loadQuran(dirs.resourcesDir).meta, (progress, message, extra) =>
        onProgress({ id: req.id, stage: 'export', progress, message, ...extra }),
      ),
  };

  return { calls, stop: () => void worker?.terminate() };
}
