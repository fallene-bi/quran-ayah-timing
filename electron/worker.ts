/**
 * Worker d'analyse (worker_threads) : garde le modèle chargé entre les fichiers et ne bloque pas
 * le processus principal. Les fichiers sont analysés l'un après l'autre (file d'attente).
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { AnalyzeOptions } from '../shared/types';
import { analyzeFile } from './pipeline/analyze';

export type WorkerIn = { type: 'analyze'; id: string; path: string; options: AnalyzeOptions } | { type: 'cancel'; id: string };

export type WorkerOut =
  | { type: 'progress'; id: string; stage: string; progress: number; message?: string }
  | { type: 'result'; id: string; result: unknown }
  | { type: 'error'; id: string; message: string };

const { resourcesDir, cacheDir } = workerData as { resourcesDir: string; cacheDir: string };
const queue: Extract<WorkerIn, { type: 'analyze' }>[] = [];
const controllers = new Map<string, AbortController>();
let busy = false;

const post = (msg: WorkerOut) => parentPort!.postMessage(msg);

async function next() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  const controller = controllers.get(job.id)!;
  try {
    const result = await analyzeFile(job.path, job.options, {
      resourcesDir,
      cacheDir,
      signal: controller.signal,
      progress: (stage, progress, message) => post({ type: 'progress', id: job.id, stage, progress, message }),
    });
    post({ type: 'result', id: job.id, result });
  } catch (e) {
    post({ type: 'error', id: job.id, message: e instanceof Error ? e.message : String(e) });
  } finally {
    controllers.delete(job.id);
    busy = false;
    void next();
  }
}

parentPort!.on('message', (msg: WorkerIn) => {
  if (msg.type === 'analyze') {
    controllers.set(msg.id, new AbortController());
    queue.push(msg);
    post({ type: 'progress', id: msg.id, stage: 'queued', progress: 0, message: 'En attente' });
    void next();
  } else {
    const i = queue.findIndex((j) => j.id === msg.id);
    if (i >= 0) {
      queue.splice(i, 1);
      controllers.delete(msg.id);
      post({ type: 'error', id: msg.id, message: 'Annulé' });
    } else controllers.get(msg.id)?.abort();
  }
});
