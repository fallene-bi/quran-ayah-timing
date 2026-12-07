/**
 * Worker de calcul (worker_threads) : garde les modèles chargés entre les tâches et ne bloque pas
 * le processus principal. Tâches traitées l'une après l'autre : analyse, minutage des mots,
 * vérification des fichiers exportés.
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { AnalyzeOptions, FixRequest, ProgressExtra, VerifyRequest, WordsRequest } from '../shared/types';
import { analyzeFile } from './pipeline/analyze';
import { decodePcm } from './pipeline/audio';
import { loadQuran } from './pipeline/quran';
import { fixVerses } from './pipeline/fix';
import { verifyFiles } from './pipeline/verify';
import { computeWords } from './pipeline/words';
import { setModelsDir } from './pipeline/models';

export type WorkerJob =
  | { kind: 'analyze'; id: string; path: string; options: AnalyzeOptions }
  | { kind: 'words'; id: string; request: WordsRequest }
  | { kind: 'verify'; id: string; request: VerifyRequest }
  | { kind: 'fix'; id: string; request: FixRequest };

/** `key` distingue plusieurs tâches d'un même fichier (analyse, mots, vérification) */
export type WorkerIn = { type: 'job'; key: string; job: WorkerJob } | { type: 'cancel'; key: string };

export type WorkerOut =
  | ({ type: 'progress'; key: string; id: string; stage: string; progress: number; message?: string } & ProgressExtra)
  | { type: 'result'; key: string; result: unknown }
  | { type: 'error'; key: string; message: string };

const { resourcesDir, cacheDir, modelsDir } = workerData as { resourcesDir: string; cacheDir: string; modelsDir: string };
setModelsDir(modelsDir);
const queue: { key: string; job: WorkerJob }[] = [];
const controllers = new Map<string, AbortController>();
let busy = false;

const post = (msg: WorkerOut) => parentPort!.postMessage(msg);

async function run(job: WorkerJob, signal: AbortSignal, progress: (stage: string, p: number, m?: string, extra?: ProgressExtra) => void): Promise<unknown> {
  switch (job.kind) {
    case 'analyze':
      return analyzeFile(job.path, job.options, { resourcesDir, cacheDir, signal, progress });
    case 'words': {
      progress('words', 0, 'Lecture du fichier');
      const pcm = await decodePcm(job.request.path, signal);
      return computeWords(pcm, job.request.verses, loadQuran(resourcesDir, job.request.riwaya), cacheDir, signal, (p, m, x) => progress('words', p, m, x));
    }
    case 'verify':
      return verifyFiles(job.request, loadQuran(resourcesDir, job.request.riwaya), cacheDir, signal, (p, m, x) => progress('verify', p, m, x));
    case 'fix': {
      progress('fix', 0, 'Lecture du fichier');
      const pcm = await decodePcm(job.request.path, signal);
      return fixVerses(pcm, job.request, loadQuran(resourcesDir, job.request.riwaya), cacheDir, signal, (p, m, x) => progress('fix', p, m, x));
    }
  }
}

async function next() {
  if (busy) return;
  const item = queue.shift();
  if (!item) return;
  busy = true;
  const { key, job } = item;
  const controller = controllers.get(key)!;
  try {
    const result = await run(job, controller.signal, (stage, progress, message, extra) => post({ type: 'progress', key, id: job.id, stage, progress, message, ...extra }));
    post({ type: 'result', key, result });
  } catch (e) {
    post({ type: 'error', key, message: e instanceof Error ? e.message : String(e) });
  } finally {
    controllers.delete(key);
    busy = false;
    void next();
  }
}

parentPort!.on('message', (msg: WorkerIn) => {
  if (msg.type === 'job') {
    controllers.set(msg.key, new AbortController());
    queue.push({ key: msg.key, job: msg.job });
    if (msg.job.kind === 'analyze') post({ type: 'progress', key: msg.key, id: msg.job.id, stage: 'queued', progress: 0, message: 'En attente' });
    void next();
  } else {
    const i = queue.findIndex((j) => j.key === msg.key);
    if (i >= 0) {
      queue.splice(i, 1);
      controllers.delete(msg.key);
      post({ type: 'error', key: msg.key, message: 'Annulé' });
    } else controllers.get(msg.key)?.abort();
  }
});
