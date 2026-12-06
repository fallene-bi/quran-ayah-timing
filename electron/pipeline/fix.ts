/**
 * Correction automatique des versets signalés par la vérification. Pour chaque verset, le texte du
 * verset précédent, du verset lui-même et du suivant est aligné (CTC) sur l'audio qui les couvre :
 * les deux coupures du verset sont replacées entre la dernière lettre d'un verset et la première du
 * suivant, au point le plus calme. Si l'alignement n'est pas sûr, le verset est laissé tel quel.
 */
import type { FixRequest, FixResult, ProgressExtra, VerseSegment } from '../../shared/types';
import { frameEnergy, quietestPoint, SAMPLE_RATE } from './audio';
import { CTC_FRAME, forcedAlign, loadCtc, runCached } from './ctc';
import type { QuranText } from './quran';

/** Audio pris en plus quand le verset n'a pas de voisin (début ou fin du fichier) */
const EDGE_MARGIN = 4;

export async function fixVerses(
  pcm: Float32Array,
  req: FixRequest,
  q: QuranText,
  cacheDir: string,
  signal: AbortSignal,
  progress: (fraction: number, message: string, extra?: ProgressExtra) => void,
): Promise<FixResult> {
  progress(0, 'Chargement du modèle d’alignement');
  const rt = await loadCtc(cacheDir, (f) => progress(0, `Téléchargement du modèle d’alignement ${Math.round(f * 100)} %`, { download: f }));
  const db = frameEnergy(pcm);
  const duration = pcm.length / SAMPLE_RATE;
  const verses: VerseSegment[] = req.verses.map((v) => ({ ...v }));
  const key = (v: VerseSegment) => `${v.surah}:${v.ayah}`;
  const changed = new Set<string>();
  const failed: string[] = [];

  for (let n = 0; n < req.targets.length; n++) {
    if (signal.aborted) throw new Error('Annulé');
    const i = verses.findIndex((v) => key(v) === req.targets[n]);
    progress(n / req.targets.length, `Correction ${n + 1}/${req.targets.length}`, { count: [n + 1, req.targets.length] });
    if (i < 0) continue;
    const prev = verses[i - 1];
    const v = verses[i];
    const next = verses[i + 1];
    const group = [prev, v, next].filter((x): x is VerseSegment => !!x);
    const first = q.verseStart.get(key(group[0]));
    const last = group[group.length - 1];
    const lastStart = q.verseStart.get(key(last));
    const lastLen = q.verseLength.get(key(last));
    if (first === undefined || lastStart === undefined || !lastLen) {
      failed.push(key(v));
      continue;
    }
    const from = prev ? prev.start : Math.max(0, v.start - EDGE_MARGIN);
    const to = next ? next.end : Math.min(duration, v.end + EDGE_MARGIN);
    const a = Math.floor(from * SAMPLE_RATE);
    const b = Math.min(pcm.length, Math.ceil(to * SAMPLE_RATE));
    const em = await runCached(rt, pcm.slice(a, b), cacheDir);
    const al = forcedAlign(rt, em, q, first, lastStart + lastLen);
    const words = lastStart + lastLen - first;
    if (!al || al.score < -2.5 || al.skipped > Math.max(2, words / 8)) {
      failed.push(key(v));
      continue;
    }
    // Instants (dans le fichier) de la fin de la dernière lettre et du début de la première lettre d'un verset
    const span = (vs: VerseSegment) => {
      const s = q.verseStart.get(key(vs))! - first;
      const len = q.verseLength.get(key(vs))!;
      const list = al.words.slice(s, s + len).filter((w) => w.start >= 0 && w.end >= 0);
      if (!list.length) return null;
      return { start: from + list[0].start * CTC_FRAME, end: from + (list[list.length - 1].end + 1) * CTC_FRAME };
    };
    const cut = (t0: number, t1: number) => {
      const gap = t1 - t0;
      const target = t1 - Math.min(gap / 2, 0.35);
      return gap > 0.1 ? quietestPoint(db, Math.max(t0, target - 0.08), Math.min(t1, target + 0.08)) : (t0 + t1) / 2;
    };
    const sv = span(v);
    if (!sv) {
      failed.push(key(v));
      continue;
    }
    const before = { start: v.start, end: v.end };
    const sp = prev ? span(prev) : null;
    const sn = next ? span(next) : null;
    const round = (t: number) => Math.round(t * 1000) / 1000;
    // Début : entre le verset précédent et celui-ci (ou juste avant la voix s'il n'y a pas de voisin)
    const start = round(sp && sv.start > sp.end ? cut(sp.end, sv.start) : Math.max(from, sv.start - 0.3));
    // Fin : entre ce verset et le suivant (ou juste après la voix)
    const end = round(sn && sn.start > sv.end ? cut(sv.end, sn.start) : Math.min(to, sv.end + 0.3));
    if (end - start < 0.3) {
      failed.push(key(v));
      continue;
    }
    v.start = start;
    v.end = end;
    v.method = 'ctc';
    delete v.check;
    if (prev && prev.end > start - 0.002) prev.end = start;
    if (prev && Math.abs(prev.end - before.start) < 0.002) prev.end = start;
    if (next && (next.start < end || Math.abs(next.start - before.end) < 0.002)) next.start = end;
    for (const x of group) {
      const old = req.verses.find((o) => key(o) === key(x))!;
      if (Math.abs(old.start - x.start) > 0.005 || Math.abs(old.end - x.end) > 0.005) {
        changed.add(key(x));
        delete x.words;
      }
    }
  }
  progress(1, 'Correction terminée');
  return { verses, changed: [...changed], failed };
}
