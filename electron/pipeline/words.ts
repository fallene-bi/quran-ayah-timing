/**
 * Minutage de chaque mot : pour chaque verset (début et fin connus), alignement forcé CTC de son
 * texte exact sur son audio. Sert au karaoké et à l'export des minutages par mot.
 */
import type { ProgressExtra, VerseSegment, WordTiming } from '../../shared/types';
import { SAMPLE_RATE } from './audio';
import { CTC_FRAME, forcedAlign, loadCtc, runCached } from './ctc';
import type { QuranText } from './quran';

export async function computeWords(
  pcm: Float32Array,
  verses: VerseSegment[],
  q: QuranText,
  cacheDir: string,
  signal: AbortSignal,
  progress: (fraction: number, message: string, extra?: ProgressExtra) => void,
): Promise<VerseSegment[]> {
  progress(0, 'Chargement du modèle d’alignement');
  const rt = await loadCtc(cacheDir, (f) => progress(0, `Téléchargement du modèle d’alignement ${Math.round(f * 100)} %`, { download: f }));
  const out: VerseSegment[] = [];
  for (let i = 0; i < verses.length; i++) {
    if (signal.aborted) throw new Error('Annulé');
    const v = verses[i];
    const first = q.verseStart.get(`${v.surah}:${v.ayah}`);
    const len = q.verseLength.get(`${v.surah}:${v.ayah}`);
    const display = q.displayWords(v.surah, v.ayah);
    let words: WordTiming[] | undefined;
    if (first !== undefined && len && v.end - v.start > 0.2) {
      const a = Math.floor(v.start * SAMPLE_RATE);
      const b = Math.min(pcm.length, Math.ceil(v.end * SAMPLE_RATE));
      const em = await runCached(rt, pcm.slice(a, b), cacheDir);
      const al = forcedAlign(rt, em, q, first, first + len);
      if (al && al.score > -3) {
        words = al.words.map((w, k) => ({
          w: display[k] ?? q.words[w.word].w,
          start: w.start < 0 ? -1 : round(v.start + w.start * CTC_FRAME),
          end: w.end < 0 ? -1 : round(v.start + (w.end + 1) * CTC_FRAME),
        }));
        // Mot non placé (lettre sautée) : entre ses voisins
        words.forEach((w, k) => {
          if (w.start >= 0) return;
          const prev = words![k - 1];
          const next = words!.slice(k + 1).find((x) => x.start >= 0);
          w.start = prev ? prev.end : v.start;
          w.end = next ? next.start : v.end;
        });
      }
    }
    out.push({ ...v, words });
    progress((i + 1) / verses.length, `Minutage des mots ${i + 1}/${verses.length}`, { count: [i + 1, verses.length] });
  }
  return out;
}

const round = (t: number) => Math.round(t * 1000) / 1000;
