/** Analyse complète d'un fichier : décodage → pauses → morceaux → transcription → alignement */
import type { AnalysisResult, AnalyzeOptions } from '../../shared/types';
import { buildChunks, decodePcm, frameEnergy, peaks, SAMPLE_RATE, speechRegions } from './audio';
import { alignAll, type Transcribed } from './align';
import { loadAsr, transcribe } from './asr';
import { loadQuran } from './quran';

export interface AnalyzeContext {
  resourcesDir: string;
  cacheDir: string;
  signal: AbortSignal;
  progress: (stage: string, fraction: number, message?: string) => void;
}

export async function analyzeFile(file: string, o: AnalyzeOptions, ctx: AnalyzeContext): Promise<AnalysisResult> {
  const check = () => {
    if (ctx.signal.aborted) throw new Error('Annulé');
  };
  ctx.progress('decode', 0, 'Lecture du fichier');
  const pcm = await decodePcm(file, ctx.signal);
  const duration = pcm.length / SAMPLE_RATE;
  check();
  ctx.progress('pauses', 0, 'Repérage des pauses');
  const db = frameEnergy(pcm);
  const chunks = buildChunks(speechRegions(db, o.minPause), db);
  const quran = loadQuran(ctx.resourcesDir);

  ctx.progress('model', 0, 'Chargement du modèle Tarteel');
  const asr = await loadAsr(o.model, ctx.cacheDir, (f) => ctx.progress('model', f, `Téléchargement du modèle ${Math.round(f * 100)} %`));
  check();

  const items: Transcribed[] = [];
  const t0 = Date.now();
  for (let i = 0; i < chunks.length; i++) {
    check();
    const c = chunks[i];
    const a = Math.max(0, Math.floor((c.start - 0.1) * SAMPLE_RATE));
    const b = Math.min(pcm.length, Math.ceil((c.end + 0.1) * SAMPLE_RATE));
    const text = await transcribe(asr, o.model, pcm.subarray(a, b));
    items.push({ chunk: c, text });
    const done = (i + 1) / chunks.length;
    const left = ((Date.now() - t0) / (i + 1)) * (chunks.length - i - 1);
    ctx.progress('asr', done, `Transcription ${i + 1}/${chunks.length}${i > 1 ? ` · reste ~${formatDuration(left / 1000)}` : ''}`);
  }

  ctx.progress('align', 0, 'Alignement sur le texte');
  const { verses, chunks: info } = alignAll(items, quran, db, { surah: o.surah, startAyah: o.startAyah, duration });
  return { duration, peaks: peaks(pcm, Math.min(200_000, Math.ceil(duration * 50))), verses, chunks: info };
}

function formatDuration(s: number): string {
  if (s < 60) return `${Math.ceil(s)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
