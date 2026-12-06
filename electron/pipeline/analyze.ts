/** Analyse complète d'un fichier : décodage → pauses → morceaux → transcription → alignement */
import type { AnalysisResult, AnalyzeOptions, ProgressExtra } from '../../shared/types';
import { buildChunks, decodePcm, frameEnergy, peaks, SAMPLE_RATE, speechRegions } from './audio';
import { alignAll, type AlignResult, type Transcribed } from './align';
import { CTC_FRAME, forcedAlign, loadCtc, runCached } from './ctc';
import { quietestPoint } from './audio';
import type { QuranText } from './quran';
import { loadAsr, transcribe } from './asr';
import { loadQuran } from './quran';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Clé du cache de transcription : même fichier (chemin, taille, date), même modèle, mêmes morceaux */
function transcriptKey(file: string, model: string, minPause: number): string {
  const st = fs.statSync(file);
  return createHash('sha1').update([path.resolve(file), st.size, st.mtimeMs, model, minPause, 2].join('|')).digest('hex').slice(0, 20);
}

function readTranscript(cacheDir: string, key: string): Transcribed[] | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(cacheDir, 'transcripts', key + '.json'), 'utf8')) as Transcribed[];
  } catch {
    return null;
  }
}

function writeTranscript(cacheDir: string, key: string, items: Transcribed[]) {
  try {
    const dir = path.join(cacheDir, 'transcripts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, key + '.json'), JSON.stringify(items));
  } catch {
    /* cache facultatif */
  }
}

export interface AnalyzeContext {
  resourcesDir: string;
  cacheDir: string;
  signal: AbortSignal;
  progress: (stage: string, fraction: number, message?: string, extra?: ProgressExtra) => void;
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
  const quran = loadQuran(ctx.resourcesDir, o.riwaya);
  const key = transcriptKey(file, o.model, o.minPause);
  const saved = readTranscript(ctx.cacheDir, key);
  const items = saved ?? (await transcribeAll(pcm, chunks, o, ctx));
  if (!saved) writeTranscript(ctx.cacheDir, key, items);
  check();
  return finish(items, pcm, db, duration, quran, o, ctx, !!saved);
}

async function transcribeAll(pcm: Float32Array, chunks: ReturnType<typeof buildChunks>, o: AnalyzeOptions, ctx: AnalyzeContext): Promise<Transcribed[]> {
  const check = () => {
    if (ctx.signal.aborted) throw new Error('Annulé');
  };
  ctx.progress('model', 0, 'Chargement du modèle Tarteel');
  const asr = await loadAsr(o.model, ctx.cacheDir, (f) => ctx.progress('model', f, `Téléchargement du modèle ${Math.round(f * 100)} %`, { download: f }));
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
    ctx.progress('asr', done, `Transcription ${i + 1}/${chunks.length}${i > 1 ? ` · reste ~${formatDuration(left / 1000)}` : ''}`, {
      count: [i + 1, chunks.length],
      eta: i > 1 ? left / 1000 : undefined,
    });
  }
  return items;
}

async function finish(items: Transcribed[], pcm: Float32Array, db: Float32Array, duration: number, quran: QuranText, o: AnalyzeOptions, ctx: AnalyzeContext, cached: boolean): Promise<AnalysisResult> {

  ctx.progress('align', 0, 'Alignement sur le texte');
  const aligned = alignAll(items, quran, db, { surah: o.surah, startAyah: o.startAyah, duration });
  // CTC seulement pour les frontières sans vraie pause : une pause intérieure nette (≥ CTC_MIN_PAUSE)
  // retenue par l'alignement suffit (mesuré aussi juste que le CTC, sans son coût)
  const minPause = +(process.env['CTC_MIN_PAUSE'] ?? 0.45);
  aligned.internal = aligned.internal.filter((b) => b.pause < minPause);
  if (o.ctc && aligned.internal.length) await refineWithCtc(aligned, items, quran, pcm, db, ctx);
  // Sans CTC, une frontière sans pause nette n'est qu'une estimation : à vérifier à l'oreille
  else for (const b of aligned.internal) aligned.verses[b.verse].check = true;
  const { verses, chunks: info } = aligned;
  return { duration, peaks: peaks(pcm, Math.min(200_000, Math.ceil(duration * 50))), verses, chunks: info, riwaya: o.riwaya, cached };
}

function formatDuration(s: number): string {
  if (s < 60) return `${Math.ceil(s)} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * Frontières sans pause nette : le texte du morceau est connu (étape d'alignement), le modèle CTC
 * place chaque lettre dans le temps ; la coupure est posée au point le plus calme entre la dernière
 * lettre du verset et la première du suivant. Si l'alignement est peu sûr, l'estimation est gardée
 * et le verset est signalé « à vérifier ».
 */
async function refineWithCtc(a: AlignResult, items: Transcribed[], q: QuranText, pcm: Float32Array, db: Float32Array, ctx: AnalyzeContext) {
  ctx.progress('ctc', 0, 'Chargement du modèle d’alignement');
  let rt;
  try {
    rt = await loadCtc(ctx.cacheDir, (f) => ctx.progress('ctc', f * 0.3, `Téléchargement du modèle d’alignement ${Math.round(f * 100)} %`, { download: f }));
  } catch {
    for (const b of a.internal) a.verses[b.verse].check = true;
    return;
  }
  const byChunk = new Map<number, typeof a.internal>();
  for (const b of a.internal) (byChunk.get(b.chunk) ?? byChunk.set(b.chunk, []).get(b.chunk)!).push(b);
  let done = 0;
  for (const [c, list] of byChunk) {
    if (ctx.signal.aborted) throw new Error('Annulé');
    const mt = a.matches[c];
    const chunk = items[c].chunk;
    if (!mt) continue;
    const offset = Math.max(0, chunk.start - 0.1);
    const from = Math.floor(offset * SAMPLE_RATE);
    const to = Math.min(pcm.length, Math.ceil((chunk.end + 0.1) * SAMPLE_RATE));
    const em = await runCached(rt, pcm.slice(from, to), ctx.cacheDir);
    const al = forcedAlign(rt, em, q, mt.qs, mt.qe);
    // Alignement sûr : lettres bien reconnues en moyenne, peu de lettres sautées
    const reliable = !!al && al.score > -2.5 && al.skipped <= Math.max(2, (mt.qe - mt.qs) / 8);
    for (const b of list) {
      const v = a.verses[b.verse];
      const prev = a.verses[b.verse - 1];
      const end = al?.words[b.word - 1 - mt.qs];
      const start = al?.words[b.word - mt.qs];
      if (!reliable || !end || !start || end.end < 0 || start.start < 0 || start.start < end.end) {
        v.check = true;
        continue;
      }
      const t0 = offset + (end.end + 1) * CTC_FRAME;
      const t1 = offset + start.start * CTC_FRAME;
      // Même règle que pour les pauses : 0,35 s de silence avant la voix (au plus la moitié du silence),
      // calée sur le point le plus calme tout proche ; sans silence, entre les deux lettres
      const gap = t1 - t0;
      const target = t1 - Math.min(gap / 2, 0.35);
      const cut = gap > 0.1 ? quietestPoint(db, Math.max(t0, target - 0.08), Math.min(t1, target + 0.08)) : (t0 + t1) / 2;
      const old = v.start;
      if (process.env['QVS_DEBUG']) (v as unknown as Record<string, number>)['estimated'] = old;
      v.method = 'ctc';
      // Désaccord avec l'estimation alors que le CTC est seulement moyennement sûr : à vérifier
      if (Math.abs(cut - old) > 0.6 && al!.score < -0.8) v.check = true;
      const shared = prev && Math.abs(prev.end - old) < 0.002;
      v.start = Math.round(cut * 1000) / 1000;
      if (shared) prev.end = v.start;
    }
    done++;
    ctx.progress('ctc', 0.3 + (0.7 * done) / byChunk.size, `Alignement fin ${done}/${byChunk.size}`, { count: [done, byChunk.size] });
  }
}
