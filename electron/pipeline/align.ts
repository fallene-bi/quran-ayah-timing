/**
 * Alignement de la transcription sur le texte du Coran, puis calcul des coupures verset par verset.
 *
 * 1. Chaque morceau transcrit est aligné (distance d'édition par mots, tolérante aux fautes de
 *    lettres) sur une fenêtre du Coran autour de la position courante : on obtient les mots du
 *    Coran qu'il contient. Début et fin libres, petite pénalité si l'on s'écarte de la position
 *    attendue (répétition en arrière, saut en avant).
 * 2. La position de départ est trouvée sur tout le Coran par vote de paires de mots, puis
 *    confirmée par alignement. Même recherche si le récitateur saute ailleurs (confirmée par le
 *    morceau suivant pour ne pas sauter à tort).
 * 3. Une frontière de verset entre deux morceaux est coupée au milieu de la pause ; une frontière
 *    à l'intérieur d'un morceau est estimée au prorata des lettres puis placée sur la pause
 *    intérieure la plus proche.
 */
import type { ChunkInfo, VerseSegment } from '../../shared/types';
import { quietestPoint, type Chunk } from './audio';
import { splitWords, type QuranText } from './quran';

export interface Transcribed {
  chunk: Chunk;
  text: string;
}

export interface AlignOptions {
  surah: number;
  startAyah: number;
  duration: number;
}

/** Formules hors Coran souvent récitées avant ou après (isti'adha, tasdiq) */
const EXTRA_PHRASES = ['اعوذ بالله من الشيطان الرجيم', 'صدق الله العظيم'].map((p) => p.split(' '));

/** Retire les formules hors Coran de la liste de mots (seulement si la formule entière est là) */
export function stripExtras(words: string[]): string[] {
  const out = [...words];
  for (const phrase of EXTRA_PHRASES) {
    for (let i = 0; i + phrase.length <= out.length; i++) {
      if (phrase.every((w, k) => wordCost(w, out[i + k]) < 0.34)) {
        out.splice(i, phrase.length);
        i--;
      }
    }
  }
  return out;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

const costCache = new Map<string, number>();

/** 0 = mots identiques, 1 = sans rapport */
export function wordCost(a: string, b: string): number {
  if (a === b) return 0;
  const key = a < b ? `${a}|${b}` : `${b}|${a}`;
  let c = costCache.get(key);
  if (c === undefined) {
    c = levenshtein(a, b) / Math.max(a.length, b.length);
    if (costCache.size > 500_000) costCache.clear();
    costCache.set(key, c);
  }
  return c;
}

/** Coût de substitution : proche = presque gratuit, trop différent = remplacement complet */
const sub = (a: string, b: string) => {
  const c = wordCost(a, b);
  return c <= 0.5 ? c : 1;
};
const GAP = 1;

export interface ChunkMatch {
  /** Premier mot du Coran couvert (index global) et fin exclusive */
  qs: number;
  qe: number;
  /** Coût moyen par mot entendu (0 = parfait) */
  cost: number;
  /** Mots du Coran effectivement reconnus */
  matched: number[];
}

/**
 * Alignement semi-global de `x` (mots entendus) dans les mots du Coran autour de `pointer`.
 * Début et fin libres dans la fenêtre ; pénalité de position pour préférer la suite logique.
 */
export function alignChunk(x: string[], q: QuranText, pointer: number, back = 40, ahead = 30): ChunkMatch | null {
  const n = x.length;
  if (!n) return null;
  const N = q.words.length;
  const L = Math.max(0, pointer - back);
  const R = Math.min(N, pointer + 2 * n + ahead);
  const m = R - L;
  if (m <= 0) return null;
  const W = m + 1;
  const D = new Float32Array((n + 1) * W);
  const op = new Uint8Array((n + 1) * W); // 0 début, 1 diagonale, 2 mot entendu en trop, 3 mot du Coran sauté
  for (let j = 0; j <= m; j++) {
    const pos = L + j;
    D[j] = pos >= pointer ? (pos - pointer) * 0.05 : (pointer - pos) * 0.03;
  }
  for (let i = 1; i <= n; i++) {
    const row = i * W;
    const prev = (i - 1) * W;
    D[row] = D[prev] + GAP;
    op[row] = 2;
    for (let j = 1; j <= m; j++) {
      const diag = D[prev + j - 1] + sub(x[i - 1], q.words[L + j - 1].w);
      const up = D[prev + j] + GAP;
      const left = D[row + j - 1] + GAP;
      if (diag <= up && diag <= left) {
        D[row + j] = diag;
        op[row + j] = 1;
      } else if (up <= left) {
        D[row + j] = up;
        op[row + j] = 2;
      } else {
        D[row + j] = left;
        op[row + j] = 3;
      }
    }
  }
  let end = 0;
  for (let j = 1; j <= m; j++) if (D[n * W + j] < D[n * W + end]) end = j;
  const matched: number[] = [];
  let i = n;
  let j = end;
  while (i > 0) {
    const o = op[i * W + j];
    if (o === 1) {
      if (wordCost(x[i - 1], q.words[L + j - 1].w) < 0.35) matched.push(L + j - 1);
      i--;
      j--;
    } else if (o === 2) i--;
    else j--;
  }
  const start = j;
  if (end <= start) return { qs: L + start, qe: L + start, cost: 1, matched: [] };
  matched.reverse();
  return { qs: L + start, qe: L + end, cost: (D[n * W + end] - D[start]) / n, matched };
}

/** Index des paires de mots, un par texte (Hafs, Warsh, Qalûn n'ont pas les mêmes positions) */
const bigramIndexes = new WeakMap<QuranText, Map<string, number[]>>();

function bigrams(q: QuranText): Map<string, number[]> {
  const hit = bigramIndexes.get(q);
  if (hit) return hit;
  const bigramIndex = new Map<string, number[]>();
  bigramIndexes.set(q, bigramIndex);
  for (let k = 0; k + 1 < q.words.length; k++) {
    const key = `${q.words[k].w} ${q.words[k + 1].w}`;
    const list = bigramIndex.get(key);
    if (list) list.push(k);
    else bigramIndex.set(key, [k]);
  }
  return bigramIndex;
}

/** Cherche sur tout le Coran où commence la suite de mots `x` */
export function locate(x: string[], q: QuranText): { pos: number; match: ChunkMatch } | null {
  const words = x.slice(0, 30);
  if (words.length < 2) return null;
  const index = bigrams(q);
  const votes = new Map<number, number>();
  for (let i = 0; i + 1 < words.length; i++) {
    const list = index.get(`${words[i]} ${words[i + 1]}`);
    // Une paire présente des centaines de fois (basmala…) ne dit rien de la position
    if (!list || list.length > 150) continue;
    for (const pos of list) {
      const bucket = Math.max(0, pos - i) >> 3;
      votes.set(bucket, (votes.get(bucket) ?? 0) + 1 / Math.sqrt(list.length));
    }
  }
  const candidates = [...votes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  let best: { pos: number; match: ChunkMatch } | null = null;
  for (const [bucket] of candidates) {
    const pos = bucket << 3;
    const match = alignChunk(words, q, pos, 16, 40);
    if (match && (!best || match.cost < best.match.cost)) best = { pos: match.qs, match };
  }
  return best;
}

interface WordTime {
  time: number;
  chunk: number;
  atChunkStart: boolean;
}

/** Place `fraction` (0-1) de la parole du morceau sur l'axe du temps, en sautant les pauses */
function speechTime(chunk: Chunk, fraction: number): number {
  const total = chunk.regions.reduce((s, r) => s + (r.end - r.start), 0);
  let target = fraction * total;
  for (const r of chunk.regions) {
    const d = r.end - r.start;
    if (target <= d) return r.start + target;
    target -= d;
  }
  return chunk.end;
}

/**
 * Coupures à l'intérieur d'un morceau : chaque frontière estimée (ordre croissant) reçoit une
 * pause intérieure différente, dans l'ordre, en minimisant l'écart total (programmation
 * dynamique). Une frontière trop loin de toute pause est coupée au point le plus calme.
 */
function snapInside(chunk: Chunk, estimates: number[], db: Float32Array): { cut: number; pause: number }[] {
  const pauses: number[] = [];
  const weight: number[] = [];
  for (let k = 0; k + 1 < chunk.regions.length; k++) {
    pauses.push((chunk.regions[k].end + chunk.regions[k + 1].start) / 2);
    weight.push(chunk.regions[k + 1].start - chunk.regions[k].end);
  }
  const K = estimates.length;
  const P = pauses.length;
  const tolerance = Math.max(1.5, (chunk.end - chunk.start) * 0.25);
  const skip = tolerance; // coût d'une frontière sans pause
  // cost[k][j] : meilleur coût des k premières frontières avec les j premières pauses
  const cost: number[][] = Array.from({ length: K + 1 }, () => new Array(P + 1).fill(Infinity));
  const from: number[][] = Array.from({ length: K + 1 }, () => new Array(P + 1).fill(0));
  for (let j = 0; j <= P; j++) cost[0][j] = 0;
  for (let k = 1; k <= K; k++) {
    for (let j = 0; j <= P; j++) {
      // frontière k sans pause
      if (cost[k - 1][j] + skip < cost[k][j]) {
        cost[k][j] = cost[k - 1][j] + skip;
        from[k][j] = 0;
      }
      // pause j non utilisée
      if (j > 0 && cost[k][j - 1] < cost[k][j]) {
        cost[k][j] = cost[k][j - 1];
        from[k][j] = 1;
      }
      // frontière k sur la pause j (les longues pauses sont un peu préférées)
      if (j > 0) {
        const d = Math.abs(estimates[k - 1] - pauses[j - 1]);
        const c = cost[k - 1][j - 1] + (d <= tolerance ? d - Math.min(weight[j - 1], 1) * 0.5 : Infinity);
        if (c < cost[k][j]) {
          cost[k][j] = c;
          from[k][j] = 2;
        }
      }
    }
  }
  const out = new Array<{ cut: number; pause: number }>(K);
  let k = K;
  let j = P;
  while (k > 0) {
    const f = from[k][j];
    if (f === 2) {
      out[k - 1] = { cut: pauses[j - 1], pause: weight[j - 1] };
      k--;
      j--;
    } else if (f === 1) j--;
    else {
      out[k - 1] = { cut: quietestPoint(db, estimates[k - 1] - 0.4, estimates[k - 1] + 0.4), pause: 0 };
      k--;
    }
  }
  return out;
}

/** Frontière de verset située à l'intérieur d'un morceau (le récitateur n'a pas marqué de pause nette) */
export interface InternalBoundary {
  chunk: number;
  /** Index (dans `verses`) du verset qui commence ici */
  verse: number;
  /** Premier mot du verset (index global du Coran) */
  word: number;
  /** Durée (s) de la pause intérieure retenue pour la coupure, 0 si aucune */
  pause: number;
}

export interface AlignResult {
  verses: VerseSegment[];
  chunks: ChunkInfo[];
  matches: (ChunkMatch | null)[];
  internal: InternalBoundary[];
}

export function alignAll(items: Transcribed[], q: QuranText, db: Float32Array, o: AlignOptions): AlignResult {
  const words = items.map((it) => stripExtras(splitWords(it.text)));
  const matches: (ChunkMatch | null)[] = items.map(() => null);
  /** Morceau qui ne fait que répéter un passage déjà récité (fréquent en fin de sourate) */
  const repeat: boolean[] = items.map(() => false);
  /** Position dans le texte avant chaque morceau (pour repérer les reprises) */
  const before: number[] = items.map(() => -1);
  let pointer = -1;
  if (o.surah > 0) {
    const ayah = Math.max(1, o.startAyah);
    pointer = q.verseStart.get(`${o.surah}:${ayah === 1 && o.surah !== 1 && o.surah !== 9 ? 0 : ayah}`) ?? 0;
  }
  const good = (mt: ChunkMatch | null, n: number) => !!mt && mt.qe > mt.qs && mt.cost <= (n <= 2 ? 0.25 : 0.45);

  for (let i = 0; i < items.length; i++) {
    const x = words[i];
    if (!x.length) continue;
    if (pointer < 0) {
      // Départ : on cherche avec les mots des morceaux suivants pour avoir assez de contexte
      const context = words.slice(i, i + 4).flat();
      const found = locate(context, q);
      if (!found || found.match.cost > 0.5) continue;
      pointer = found.pos;
    }
    let mt = alignChunk(x, q, pointer);
    if (!good(mt, x.length) && x.length >= 4) {
      // Le récitateur est peut-être passé ailleurs : saut accepté seulement si le morceau suivant suit
      const found = locate(x, q);
      if (found && found.match.cost < 0.3) {
        const next = words.slice(i + 1).find((w) => w.length);
        const follow = next ? alignChunk(next, q, found.match.qe, 4, 20) : null;
        if (!next || good(follow, next.length)) mt = found.match;
      }
    }
    if (!good(mt, x.length)) continue;
    matches[i] = mt;
    before[i] = pointer;
    repeat[i] = mt!.qe <= pointer && i > 0 && matches.slice(0, i).some(Boolean);
    pointer = Math.max(pointer, mt!.qe);
  }

  // Temps de chaque mot du Coran (première fois qu'il est récité)
  const times = new Map<number, WordTime>();
  const lastChunk = new Map<string, number>();
  const firstChunk = new Map<string, number>();
  const heardIn = new Map<string, Set<number>>();
  const recognized = new Set<number>();
  matches.forEach((mt, c) => {
    if (!mt) return;
    mt.matched.forEach((k) => recognized.add(k));
    const chunk = items[c].chunk;
    if (repeat[c]) {
      // Une répétition ne prolonge pas les versets : elle reste hors des fichiers exportés
      for (let k = mt.qs; k < mt.qe; k++) {
        const key = `${q.words[k].surah}:${q.words[k].ayah}`;
        (heardIn.get(key) ?? heardIn.set(key, new Set()).get(key)!).add(c);
      }
      return;
    }
    const lens: number[] = [];
    for (let k = mt.qs; k < mt.qe; k++) lens.push(q.words[k].w.length + 1);
    const total = lens.reduce((a, b) => a + b, 0);
    let acc = 0;
    for (let k = mt.qs; k < mt.qe; k++) {
      const key = `${q.words[k].surah}:${q.words[k].ayah}`;
      if (!times.has(k)) times.set(k, { time: speechTime(chunk, acc / total), chunk: c, atChunkStart: k === mt.qs });
      acc += lens[k - mt.qs];
      lastChunk.set(key, Math.max(lastChunk.get(key) ?? -1, c));
      if (!firstChunk.has(key)) firstChunk.set(key, c);
      (heardIn.get(key) ?? heardIn.set(key, new Set()).get(key)!).add(c);
    }
  });

  // Versets trouvés, dans l'ordre du texte
  const keys = [...new Set([...times.keys()].sort((a, b) => a - b).map((k) => `${q.words[k].surah}:${q.words[k].ayah}`))];
  const starts = new Array<number>(keys.length).fill(0);
  const inside = new Map<number, { v: number; t: number }[]>();
  const internal: InternalBoundary[] = [];
  keys.forEach((key, v) => {
    const first = q.verseStart.get(key)!;
    const len = q.verseLength.get(key)!;
    let wt: WordTime | undefined;
    for (let k = first; k < first + len && !wt; k++) wt = times.get(k);
    if (!wt) return;
    const chunk = items[wt.chunk].chunk;
    if (wt.atChunkStart) {
      const prev = wt.chunk > 0 ? items[wt.chunk - 1].chunk.end : 0;
      starts[v] = chunk.start - Math.min((chunk.start - prev) * 0.5, 0.35);
    } else {
      (inside.get(wt.chunk) ?? inside.set(wt.chunk, []).get(wt.chunk)!).push({ v, t: wt.time });
      internal.push({ chunk: wt.chunk, verse: v, word: first, pause: 0 });
    }
  });
  inside.forEach((list, c) => {
    const cuts = snapInside(items[c].chunk, list.map((e) => e.t), db);
    list.forEach((e, k) => {
      starts[e.v] = cuts[k].cut;
      const b = internal.find((x) => x.verse === e.v);
      if (b) b.pause = cuts[k].pause;
    });
  });
  const tailAfter = (c: number) => {
    const end = items[c].chunk.end;
    const next = c + 1 < items.length ? items[c + 1].chunk.start : o.duration;
    return Math.min(end + Math.min((next - end) * 0.5, 0.6), o.duration);
  };

  const verses: VerseSegment[] = [];

  keys.forEach((key, v) => {
    const [surah, ayah] = key.split(':').map(Number);
    let start = Math.max(0, starts[v]);
    if (v > 0) start = Math.max(start, verses[v - 1].start + 0.1);
    let end: number;
    const last = lastChunk.get(key)!;
    if (v + 1 < keys.length) {
      const nextFirst = firstChunk.get(keys[v + 1])!;
      // Rien d'autre entre ce verset et le suivant : la coupure est commune
      const between = matches.slice(last + 1, nextFirst).some((mt, k) => (!mt || repeat[last + 1 + k]) && words[last + 1 + k].length);
      end = between ? tailAfter(last) : starts[v + 1];
    } else end = tailAfter(last);
    end = Math.max(end, start + 0.1);
    if (v > 0 && verses[v - 1].end > start) verses[v - 1].end = start;
    const first = q.verseStart.get(key)!;
    const len = q.verseLength.get(key)!;
    let ok = 0;
    for (let k = first; k < first + len; k++) if (recognized.has(k)) ok++;
    const heard = [...(heardIn.get(key) ?? [])].map((c) => items[c].text).join(' … ');
    verses.push({
      surah,
      ayah,
      start: round(start),
      end: round(end),
      confidence: Math.round((ok / Math.max(1, len)) * 100) / 100,
      heard: heard.length > 400 ? heard.slice(0, 400) + '…' : heard,
    });
  });
  // Reprise : le récitateur commence un verset, s'arrête, puis le reprend depuis son début au
  // morceau suivant. Le verset commence à la reprise ; le premier essai n'appartient à aucun verset.
  matches.forEach((mt, c) => {
    if (!mt || repeat[c] || mt.qs >= before[c] || mt.qe <= before[c]) return;
    const w = q.words[mt.qs];
    if (w.index !== 0) return;
    const vi = keys.indexOf(`${w.surah}:${w.ayah}`);
    const v = verses[vi];
    if (vi < 0 || firstChunk.get(keys[vi]) === c) return;
    const chunk = items[c].chunk;
    const prevEnd = c > 0 ? items[c - 1].chunk.end : 0;
    const restart = round(chunk.start - Math.min((chunk.start - prevEnd) * 0.5, 0.35));
    if (restart <= v.start || restart >= v.end - 0.3) return;
    const oldStart = v.start;
    v.start = restart;
    v.method = 'pause';
    delete v.check;
    if (vi > 0) verses[vi - 1].end = Math.min(verses[vi - 1].end, oldStart);
    // Cette frontière n'est plus à affiner par CTC (l'ancienne était dans le premier essai)
    for (let k = internal.length - 1; k >= 0; k--) if (internal[k].verse === vi) internal.splice(k, 1);
  });
  for (const v of verses) v.end = round(v.end);

  const ref = (k: number): [number, number, number] => [q.words[k].surah, q.words[k].ayah, q.words[k].index + 1];
  const chunks: ChunkInfo[] = items.map((it, c) => {
    const mt = matches[c];
    return {
      start: round(it.chunk.start),
      end: round(it.chunk.end),
      text: it.text,
      from: mt ? ref(mt.qs) : null,
      to: mt ? ref(mt.qe - 1) : null,
      cost: mt ? Math.round(mt.cost * 100) / 100 : 1,
    };
  });
  verses.forEach((v) => (v.method = 'pause'));
  for (const b of internal) verses[b.verse].method = b.pause > 0 ? 'pause' : 'estimate';
  return { verses, chunks, matches, internal };
}

const round = (t: number) => Math.round(t * 1000) / 1000;
