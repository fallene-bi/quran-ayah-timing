/** Analyse complète d'un fichier : décodage → pauses → morceaux → transcription → alignement */
import type { AnalysisResult, AnalyzeOptions, ProgressExtra } from '../../shared/types';
import { buildChunks, decodePcm, frameEnergy, peaks, SAMPLE_RATE, speechRegions } from './audio';
import { alignAll, type AlignResult, type Transcribed } from './align';
import { CTC_FRAME, forcedAlign, loadCtc, runCached, type CtcAlignment } from './ctc';

/** Demi-largeur (s) de l'extrait passé au modèle CTC autour d'une frontière estimée */
const CTC_WINDOW = +(process.env['CTC_WINDOW'] ?? 4);
import { quietestPoint } from './audio';
import type { QuranText } from './quran';
import { loadAsr, transcribe } from './asr';
import { loadQuran } from './quran';
import { analyzeFast } from './fast';
import { noorAvailable } from './noor';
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
  // Analyse rapide (Hafs) : modèle de Noor + alignement sur le texte ; repli sur Whisper si elle échoue
  if (o.riwaya === 'hafs' && (o.engine ?? 'auto') === 'auto' && process.env['QVS_ENGINE'] !== 'whisper' && noorAvailable()) {
    const fast = await analyzeFast(pcm, quran, { cacheDir: ctx.cacheDir, signal: ctx.signal, progress: (st, f, m) => ctx.progress(st, f, m), ctc: o.ctc, surah: o.surah, startAyah: o.startAyah }).catch(
      (e: unknown) => {
        if (ctx.signal.aborted) throw e;
        return null;
      },
    );
    if (fast) return { duration, peaks: peaks(pcm, Math.min(200_000, Math.ceil(duration * 50))), verses: fast.verses, chunks: fast.chunks, riwaya: o.riwaya, cached: false };
  }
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

  /** Alignement des lettres sur un extrait, ou null s'il est peu sûr */
  const alignOn = async (from: number, to: number, qs: number, qe: number, freeEdges: boolean) => {
    const em = await runCached(rt, pcm.slice(from, to), ctx.cacheDir);
    const al = forcedAlign(rt, em, q, qs, qe, freeEdges);
    // Alignement sûr : lettres bien reconnues en moyenne, peu de lettres sautées
    return al && al.score > -2.5 && al.skipped <= Math.max(2, (qe - qs) / 8) ? al : null;
  };

  /**
   * Coupure entre la fin du mot `b.word - 1` et le début du mot `b.word`, d'après un alignement dont
   * la trame 0 est à `offset` (s). `edge` : marge exigée (s) entre les deux mots et les bords de l'extrait.
   */
  const cutFrom = (al: CtcAlignment, qs: number, b: (typeof a.internal)[number], offset: number, edge: number) => {
    const end = al.words[b.word - 1 - qs];
    const start = al.words[b.word - qs];
    if (!end || !start || end.end < 0 || start.start < 0 || start.start < end.end) return null;
    if (edge && (end.start * CTC_FRAME < edge || (al.frames - start.end) * CTC_FRAME < edge)) return null;
    const t0 = offset + (end.end + 1) * CTC_FRAME;
    const t1 = offset + start.start * CTC_FRAME;
    // Même règle que pour les pauses : 0,35 s de silence avant la voix (au plus la moitié du silence),
    // calée sur le point le plus calme tout proche ; sans silence, entre les deux lettres
    const gap = t1 - t0;
    const target = t1 - Math.min(gap / 2, 0.35);
    return gap > 0.1 ? quietestPoint(db, Math.max(t0, target - 0.08), Math.min(t1, target + 0.08)) : (t0 + t1) / 2;
  };

  const apply = (b: (typeof a.internal)[number], cut: number, score: number) => {
    const v = a.verses[b.verse];
    const prev = a.verses[b.verse - 1];
    const old = v.start;
    if (process.env['QVS_DEBUG']) (v as unknown as Record<string, number>)['estimated'] = old;
    v.method = 'ctc';
    // Désaccord avec l'estimation alors que le CTC est seulement moyennement sûr : à vérifier
    if (Math.abs(cut - old) > 0.6 && score < -0.8) v.check = true;
    const shared = prev && Math.abs(prev.end - old) < 0.002;
    v.start = Math.round(cut * 1000) / 1000;
    if (shared) prev.end = v.start;
  };

  let done = 0;
  for (const [c, list] of byChunk) {
    if (ctx.signal.aborted) throw new Error('Annulé');
    const mt = a.matches[c];
    const chunk = items[c].chunk;
    if (!mt) continue;
    const lo = Math.max(0, chunk.start - 0.1);
    const hi = Math.min(pcm.length / SAMPLE_RATE, chunk.end + 0.1);

    // 1. Fenêtre de ±CTC_WINDOW s autour de chaque frontière estimée (fenêtres voisines fusionnées) : le modèle
    //    CTC coûte ~0,7 s par seconde d'audio, le morceau entier (jusqu'à 24 s) n'est passé qu'en dernier recours.
    const left: typeof list = [];
    const windows: { from: number; to: number; list: typeof list }[] = [];
    for (const b of [...list].sort((x, y) => a.verses[x.verse].start - a.verses[y.verse].start)) {
      const est = a.verses[b.verse].start;
      const from = Math.max(lo, est - CTC_WINDOW);
      const to = Math.min(hi, est + CTC_WINDOW);
      const last = windows[windows.length - 1];
      if (last && from <= last.to) {
        last.to = to;
        last.list.push(b);
      } else windows.push({ from, to, list: [b] });
    }
    const covered = windows.reduce((sum, w) => sum + w.to - w.from, 0);
    if (covered > 0.7 * (hi - lo)) left.push(...list);
    else
      for (const w of windows) {
        const words = w.list.map((b) => b.word);
        // Texte un peu plus large que l'extrait (bords libres) : ~3 mots par seconde au plus de chaque côté
        const span = Math.ceil(CTC_WINDOW * 3);
        const qs = Math.max(mt.qs, Math.min(...words) - span);
        const qe = Math.min(mt.qe, Math.max(...words) + span);
        const al = await alignOn(Math.floor(w.from * SAMPLE_RATE), Math.ceil(w.to * SAMPLE_RATE), qs, qe, true);
        for (const b of w.list) {
          const cut = al && cutFrom(al, qs, b, w.from, 0.5);
          // Coupure plausible : près de l'estimation (le texte entendu situe déjà la frontière à quelques secondes près)
          if (cut != null && Math.abs(cut - a.verses[b.verse].start) < CTC_WINDOW - 1) apply(b, cut, al!.score);
          else left.push(b);
        }
      }

    // 2. Morceau entier, texte exact du morceau (méthode d'origine)
    if (left.length) {
      const al = await alignOn(Math.floor(lo * SAMPLE_RATE), Math.ceil(hi * SAMPLE_RATE), mt.qs, mt.qe, false);
      for (const b of left) {
        const cut = al && cutFrom(al, mt.qs, b, lo, 0);
        if (cut == null) a.verses[b.verse].check = true;
        else apply(b, cut, al!.score);
      }
    }
    done++;
    ctx.progress('ctc', 0.3 + (0.7 * done) / byChunk.size, `Alignement fin ${done}/${byChunk.size}`, { count: [done, byChunk.size] });
  }
}
