/**
 * Analyse rapide (lecture Hafs) : le petit modèle de Noor donne la probabilité de chaque lettre toutes
 * les 20 ms (noor.ts) ; un alignement de Viterbi confronte ces probabilités au texte connu du passage
 * récité, lettre par lettre, sans transcription libre. Puis :
 * - coupure de chaque verset dans le silence qui le précède (même règle que l'analyse classique) ;
 * - contrôle par le gros modèle wav2vec2 (ctc.ts), seulement autour des débuts de verset douteux
 *   (pas de silence net, lettres mal reconnues ou sautées, verset non entendu) ;
 * - minutage des mots tiré du même alignement (karaoké, export par mot, sans seconde passe).
 *
 * Le passage récité (sourate, premier et dernier verset) est trouvé à partir du texte lu par le modèle
 * au début et à la fin du fichier. Si quelque chose ne colle pas, l'appelant reprend l'analyse classique.
 */
import type { ChunkInfo, VerseSegment, WordTiming } from '../../shared/types';
import { SAMPLE_RATE } from './audio';
import { locate, stripExtras } from './align';
import { CTC_FRAME, forcedAlign, loadCtc, runCached } from './ctc';
import { loadNoor, noorEmissions, NOOR_FRAME, type NoorEmissions, type NoorRuntime } from './noor';
import { splitWords, type QuranText } from './quran';

const FR = NOOR_FRAME;
/** Pénalités (log-probabilité) : lettre sautée, retour en arrière du récitateur, mots sautés */
const SKIP = -9;
const REPEAT = -14;
const SKIP_WORDS = -20;
/** Mémoire du chemin limitée à ~300 Mo : faisceau plus étroit sur les très longs fichiers */
const BACK_BUDGET = 300e6;

export interface FastContext {
  cacheDir: string;
  signal: AbortSignal;
  progress: (stage: string, fraction: number, message?: string) => void;
  /** Contrôle des débuts douteux par wav2vec2 */
  ctc: boolean;
  /** Sourate imposée (0 = automatique) et premier verset */
  surah: number;
  startAyah: number;
}

export interface FastResult {
  verses: VerseSegment[];
  chunks: ChunkInfo[];
  /** Diagnostic : score moyen par trame, versets contrôlés par wav2vec2 */
  score: number;
  checked: number;
  changed: number;
}

/** Une unité de texte : un mot du Coran (index global), ou un mot de l'isti'adha (word = -1) */
interface Unit {
  surah: number;
  ayah: number;
  word: number;
  w: string;
}

const ISTIADHA = ['اعوذ', 'بالله', 'من', 'الشيطان', 'الرجيم'];

const lse = (values: number[]) => {
  let m = -Infinity;
  for (const v of values) if (v > m) m = v;
  if (m === -Infinity) return m;
  let s = 0;
  for (const v of values) s += Math.exp(v - m);
  return m + Math.log(s);
};

const key = (s: number, a: number) => `${s}:${a}`;

/** Mots lus par le modèle (texte normalisé), avec la trame de chaque morceau */
function heardWords(em: NoorEmissions, fromEnd: boolean, need = 24): string[] {
  const list = fromEnd ? [...em.chunks].reverse() : em.chunks;
  let words: string[] = [];
  for (const c of list) {
    const w = splitWords(c.text);
    words = fromEnd ? [...w, ...words] : [...words, ...w];
    if (words.length >= need) break;
  }
  return stripExtras(words);
}

/**
 * Passage récité : premier et dernier verset (index globaux de mots). Le début est pris un peu plus tôt
 * et la fin un peu plus tard que ce qui a été lu : l'alignement choisit lui-même où commencer et finir.
 */
function findRange(em: NoorEmissions, q: QuranText, o: FastContext): { first: number; last: number; starts: number[] } | null {
  const verseOf = (w: number) => q.words[w];
  let startWord: number;
  if (o.surah) {
    const s = q.verseStart.get(key(o.surah, o.startAyah || 1));
    if (s === undefined) return null;
    startWord = s;
  } else {
    const head = locate(heardWords(em, false), q);
    if (!head) return null;
    startWord = head.pos;
  }
  const tail = locate(heardWords(em, true), q);
  const sv = verseOf(startWord);
  let endWord = tail ? tail.match.qe - 1 : -1;
  const surahEnd = (s: number) => {
    const n = q.meta[s - 1].ayahs;
    return q.verseStart.get(key(s, n))! + q.verseLength.get(key(s, n))! - 1;
  };
  if (endWord < startWord) endWord = surahEnd(sv.surah);
  const ev = verseOf(endWord);
  // Au plus quelques sourates d'un coup, dans l'ordre
  if (ev.surah < sv.surah || ev.surah - sv.surah > 4) return null;
  // Marge : deux versets avant le début lu (sauf sourate imposée), trois après la fin lue
  let firstAyah = sv.ayah <= 0 ? 1 : sv.ayah;
  if (!o.surah) firstAyah = Math.max(1, firstAyah - 2);
  const lastAyah = Math.min(q.meta[ev.surah - 1].ayahs, Math.max(1, ev.ayah) + 3);
  const first = q.verseStart.get(key(sv.surah, firstAyah))!;
  const last = q.verseStart.get(key(ev.surah, lastAyah))! + q.verseLength.get(key(ev.surah, lastAyah))! - 1;
  // Débuts possibles : les trois premiers versets de la marge (ou le verset imposé)
  const starts: number[] = [];
  for (let a = firstAyah; a <= Math.min(q.meta[sv.surah - 1].ayahs, firstAyah + (o.surah ? 0 : 3)); a++) starts.push(q.verseStart.get(key(sv.surah, a))!);
  return { first, last, starts };
}

/** Texte à aligner : isti'adha facultative, puis les versets, la basmala devant chaque verset 1 (sauf sourates 1 et 9) */
function buildUnits(q: QuranText, first: number, last: number): { units: Unit[]; initial: number[] } {
  const units: Unit[] = ISTIADHA.map((w) => ({ surah: 0, ayah: -1, word: -1, w }));
  const initial = [0];
  for (let k = first; k <= last; k++) {
    const qw = q.words[k];
    if (qw.ayah === 1 && qw.index === 0 && qw.surah !== 1 && qw.surah !== 9) {
      const b = q.verseStart.get(key(qw.surah, 0))!;
      const n = q.verseLength.get(key(qw.surah, 0))!;
      if (k === first) initial.push(units.length);
      for (let j = b; j < b + n; j++) units.push({ surah: qw.surah, ayah: 0, word: j, w: q.words[j].w });
    }
    if (qw.ayah === 0) continue;
    units.push({ surah: qw.surah, ayah: qw.ayah, word: k, w: qw.w });
  }
  return { units, initial };
}

interface Path {
  /** Pour chaque lettre placée : trame, unité, log-probabilité */
  frames: Int32Array;
  units: Int32Array;
  probs: Float32Array;
  /** Lettre vraiment entendue à cette trame (plus probable qu'un blanc) : seules ces trames placent début et fin */
  solid: Uint8Array;
  length: number;
  /** Unités dont des lettres ont été sautées (une entrée par lettre) */
  skipped: number[];
  /** Reprises : trame de la reprise, unité où le récitateur revient */
  restarts: { frame: number; unit: number }[];
  score: number;
}

/**
 * Viterbi CTC à faisceau sur tout le passage. États : blanc / lettre alternés. Mouvements : rester,
 * avancer, sauter le blanc entre deux lettres différentes, sauter une lettre (pénalité), et, au début
 * d'un mot pendant un silence : revenir jusqu'à 45 mots en arrière (le récitateur reprend) ou sauter
 * jusqu'à 5 mots (pénalités).
 */
function viterbi(em: NoorEmissions, tokens: string[], units: Unit[], initial: number[], endUnits: Set<number>, signal: AbortSignal): Path | null {
  const V = em.vocab;
  const F = em.frames;
  const id = (c: string) => tokens.indexOf(c);
  const blankTokens = [0, id('ء'), id('▁')].filter((x) => x >= 0);
  const letterTokens = new Map<string, number[]>();
  for (let i = 0; i < tokens.length; i++) if ([...tokens[i]].length === 1 && !blankTokens.includes(i)) letterTokens.set(tokens[i], [i]);
  // Alif souvent non prononcé (lettre de prolongation) ; ta marbuta lue t ou h
  letterTokens.set('ا', [id('ا'), ...blankTokens.filter((t) => t !== id('ء'))]);
  letterTokens.set('ه', [id('ه'), id('ت')]);

  const letters: { cls: number; unit: number; alif: boolean }[] = [];
  const classes = new Map<string, { n: number; t: number[] }>();
  const wordStart: number[] = [];
  units.forEach((u, i) => {
    wordStart.push(2 * letters.length);
    for (const ch of u.w) {
      const t = letterTokens.get(ch);
      if (!t) continue;
      const k = t.join();
      if (!classes.has(k)) classes.set(k, { n: classes.size, t });
      letters.push({ cls: classes.get(k)!.n, unit: i, alif: ch === 'ا' });
    }
  });
  wordStart.push(2 * letters.length);
  const L = letters.length;
  const S = 2 * L + 1;
  if (!L || F < 10) return null;
  const unitAt = new Int32Array(S).fill(-1);
  wordStart.forEach((s, i) => (unitAt[s] = i));
  const C = classes.size;
  const E = new Float32Array(F * C);
  const B = new Float32Array(F);
  for (let f = 0; f < F; f++) {
    const row = f * V;
    B[f] = lse(blankTokens.map((t) => em.logp[row + t]));
    for (const { n, t } of classes.values()) E[f * C + n] = t.length === 1 ? em.logp[row + t[0]] : lse(t.map((x) => em.logp[row + x]));
  }
  const cls = Int32Array.from(letters, (l) => l.cls);

  const w = Math.min(S, Math.max(600, Math.min(2400, Math.floor(BACK_BUDGET / F))));
  const back = new Uint8Array(F * w);
  const jumps = new Map<number, number>();
  const lo = new Int32Array(F);
  let prev = new Float64Array(S).fill(-Infinity);
  let cur = new Float64Array(S).fill(-Infinity);
  for (const i of initial) prev[wordStart[i]] = B[0];
  let best = 0;
  let pl = 0;
  let top = 0;
  for (let f = 1; f < F; f++) {
    if ((f & 4095) === 0 && signal.aborted) throw new Error('Annulé');
    const a = Math.max(0, Math.min(S - w, Math.max(best - (w >> 1), top - Math.round(w * 0.46))));
    lo[f] = a;
    let mb = -Infinity;
    let mi = 0;
    const jump = B[f] > -0.2 && f % 5 === 0;
    const eRow = f * C;
    for (let x = a; x < a + w; x++) {
      let b = prev[x];
      let m = 0;
      const isLetter = x & 1;
      if (x >= 1 && prev[x - 1] > b) ((b = prev[x - 1]), (m = 1));
      if (isLetter && x >= 3) {
        const i = (x - 1) >> 1;
        if (cls[i] !== cls[i - 1] && prev[x - 2] > b) ((b = prev[x - 2]), (m = 2));
      }
      if (x >= 3 && !isLetter && prev[x - 3] + SKIP > b) ((b = prev[x - 3] + SKIP), (m = 3));
      if (isLetter && x >= 4 && prev[x - 4] + SKIP > b) ((b = prev[x - 4] + SKIP), (m = 4));
      let j = 0;
      if (jump && !isLetter && unitAt[x] >= 0) {
        const i = unitAt[x];
        for (let k = i + 1; k <= i + 45 && k < wordStart.length; k++) {
          const y = wordStart[k];
          if (y >= pl + w) break;
          if (prev[y] + REPEAT > b) ((b = prev[y] + REPEAT), (j = y - x));
        }
        for (let k = i - 1; k >= i - 5 && k >= 0; k--) {
          const y = wordStart[k];
          if (y < pl) break;
          if (prev[y] + SKIP_WORDS > b) ((b = prev[y] + SKIP_WORDS), (j = y - x));
        }
      }
      const val = b + (isLetter ? E[eRow + cls[(x - 1) >> 1]] : B[f]);
      cur[x] = val;
      if (j) {
        jumps.set(f * w + x - a, j);
        back[f * w + x - a] = 255;
      } else back[f * w + x - a] = m;
      if (val > mb) ((mb = val), (mi = x));
    }
    for (let x = pl; x < Math.min(pl + w, S); x++) prev[x] = -Infinity;
    [prev, cur] = [cur, prev];
    best = mi;
    pl = a;
    if (mi > top) top = mi;
  }
  // Fin libre : après la dernière lettre d'une des unités de fin possibles
  let x = -1;
  for (let s = pl; s < Math.min(pl + w, S); s++) {
    const u = s & 1 ? letters[(s - 1) >> 1].unit : unitAt[s] > 0 ? unitAt[s] - 1 : -1;
    const atEnd = s & 1 ? wordStart[u + 1] === s + 1 : true;
    if (u >= 0 && atEnd && endUnits.has(u) && (x < 0 || prev[s] > prev[x])) x = s;
  }
  if (x < 0 || prev[x] === -Infinity) return null;
  const score = prev[x] / F;
  const frames: number[] = [];
  const pathUnits: number[] = [];
  const probs: number[] = [];
  const solid: number[] = [];
  const idA = id('ا');
  const skipped: number[] = [];
  const restarts: { frame: number; unit: number }[] = [];
  for (let f = F - 1; f >= 0; f--) {
    if (x & 1) {
      const i = (x - 1) >> 1;
      frames.push(f);
      pathUnits.push(letters[i].unit);
      probs.push(E[f * C + cls[i]]);
      solid.push((letters[i].alif ? em.logp[f * V + idA] : E[f * C + cls[i]]) > B[f] ? 1 : 0);
    }
    if (f === 0) break;
    const m = back[f * w + x - lo[f]];
    if (m === 255) {
      const j = jumps.get(f * w + x - lo[f])!;
      // j > 0 : on venait d'un mot plus loin, le récitateur est revenu en arrière (reprise de x)
      if (j > 0) restarts.push({ frame: f, unit: unitAt[x] });
      else for (let k = unitAt[x + j]; k < unitAt[x]; k++) skipped.push(k);
      x += j;
    } else {
      if (m === 3 || m === 4) skipped.push(letters[(x - (m === 3 ? 1 : 2)) >> 1]?.unit ?? 0);
      x -= m;
    }
  }
  frames.reverse();
  pathUnits.reverse();
  probs.reverse();
  solid.reverse();
  return {
    solid: Uint8Array.from(solid),
    frames: Int32Array.from(frames),
    units: Int32Array.from(pathUnits),
    probs: Float32Array.from(probs),
    length: frames.length,
    skipped,
    restarts: restarts.reverse(),
    score,
  };
}

/** Plus long silence entre les trames a et b (début, longueur en trames), sur le niveau RMS */
function silenceIn(rms: Float32Array, th: number, hi: number, a: number, b: number): [number, number] {
  if (b - a < 3) return [-1, 0];
  const run = (h: number): [number, number] => {
    let bestLen = 0;
    let bestAt = -1;
    let r = 0;
    for (let f = a; f <= b; f++) {
      if (rms[f] < h) {
        r++;
        if (r > bestLen) ((bestLen = r), (bestAt = f - r + 1));
      } else r = 0;
    }
    return [bestAt, bestLen];
  };
  let g = run(th);
  if (g[1] >= 5) return g;
  // Pas de vrai silence : creux nettement plus bas que la voix
  let mn = Infinity;
  for (let f = a + 2; f <= b - 2; f++) mn = Math.min(mn, (rms[f - 2] + rms[f - 1] + rms[f] + rms[f + 1] + rms[f + 2]) / 5);
  if (mn < hi * 0.45) {
    g = run(Math.max(mn * 1.6, th));
    if (g[1] >= 4) return g;
  }
  return [-1, 0];
}

interface Seg {
  surah: number;
  ayah: number;
  /** Trames de la première et de la dernière lettre */
  first: number;
  last: number;
  score: number;
  letters: number;
  skipped: number;
  heard: boolean;
  restart: number;
  /** Trames (première, dernière) de chaque mot, par rang dans le verset */
  words: [number, number][];
}

export async function analyzeFast(pcm: Float32Array, q: QuranText, ctx: FastContext): Promise<FastResult | null> {
  const duration = pcm.length / SAMPLE_RATE;
  ctx.progress('model', 0, 'Chargement du modèle');
  let rt: NoorRuntime;
  try {
    rt = await loadNoor();
  } catch {
    return null;
  }
  const em = await noorEmissions(rt, pcm, ctx.signal, (f) => ctx.progress('asr', f, `Lecture des lettres ${Math.round(f * 100)} %`));
  ctx.progress('align', 0, 'Alignement sur le texte');
  const range = findRange(em, q, ctx);
  if (!range) return null;
  const { units, initial } = buildUnits(q, range.first, range.last);
  for (const s of range.starts) {
    const i = units.findIndex((u) => u.word === s);
    if (i >= 0 && !initial.includes(i)) initial.push(i);
  }
  // Fin possible après n'importe lequel des quatre derniers versets
  const endUnits = new Set<number>();
  const lastVerses = [...new Set(units.filter((u) => u.ayah > 0).map((u) => key(u.surah, u.ayah)))].slice(-4);
  units.forEach((u, i) => {
    const next = units[i + 1];
    if (u.ayah > 0 && lastVerses.includes(key(u.surah, u.ayah)) && (!next || next.ayah !== u.ayah || next.surah !== u.surah)) endUnits.add(i);
  });
  const path = viterbi(em, rt.tokens, units, initial, endUnits, ctx.signal);
  if (!path || path.score < -1.2) return null;

  // ——— Versets entendus : première et dernière lettre, score, mots ———
  const segs: Seg[] = [];
  const byKey = new Map<string, Seg>();
  let before = -1; // dernière lettre de l'isti'adha
  const segSolid = new Set<Seg>();
  for (let k = 0; k < path.length; k++) {
    const u = units[path.units[k]];
    const f = path.frames[k];
    if (u.ayah < 0) {
      if (!segs.length) before = f;
      continue;
    }
    const kk = key(u.surah, u.ayah);
    let s = byKey.get(kk);
    if (!s) {
      // Un verset n'est retenu qu'à sa première apparition dans l'ordre (les reprises le prolongent)
      if (segs.length && q.words[q.verseStart.get(kk)!] && u.surah * 1000 + u.ayah < segs[segs.length - 1].surah * 1000 + segs[segs.length - 1].ayah) continue;
      const n = q.verseLength.get(kk) ?? 0;
      s = { surah: u.surah, ayah: u.ayah, first: -1, last: -1, score: 0, letters: 0, skipped: 0, heard: true, restart: -1, words: Array.from({ length: n }, () => [-1, -1] as [number, number]) };
      byKey.set(kk, s);
      segs.push(s);
    }
    if (s !== segs[segs.length - 1]) continue;
    // Début et fin : première et dernière lettre vraiment entendue (sinon n'importe quelle lettre)
    if (path.solid[k]) {
      if (!segSolid.has(s)) ((s.first = f), segSolid.add(s));
      s.last = f;
    } else if (!segSolid.has(s)) {
      if (s.first < 0) s.first = f;
      s.last = f;
    }
    s.score += path.probs[k];
    s.letters++;
    const rank = u.word - q.verseStart.get(kk)!;
    const wd = s.words[rank];
    if (wd) {
      if (wd[0] < 0 || f < wd[0]) wd[0] = f;
      if (f > wd[1]) wd[1] = f;
    }
  }
  for (const s of segs) s.score = s.letters ? s.score / s.letters : -99;
  for (const u of path.skipped) {
    const x = units[u];
    const s = x && byKey.get(key(x.surah, x.ayah));
    if (s) s.skipped++;
  }
  // Reprise d'un verset depuis son premier mot : la coupure se place sur la reprise
  for (const r of path.restarts) {
    const u = units[r.unit];
    if (!u || u.ayah <= 0 || u.word !== q.verseStart.get(key(u.surah, u.ayah))) continue;
    const s = byKey.get(key(u.surah, u.ayah));
    if (s && r.frame > s.first && r.frame < s.last) {
      s.restart = s.first;
      s.first = r.frame;
    }
  }

  // Versets non entendus entre deux versets entendus : répartis dans l'intervalle, à vérifier
  const out: Seg[] = [];
  const order = (s: { surah: number; ayah: number }) => s.surah * 1000 + s.ayah;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const p = out[out.length - 1];
    if (p && p.surah === s.surah && s.ayah > p.ayah + 1 && s.ayah > 0) {
      const miss: number[] = [];
      for (let a = Math.max(1, p.ayah + 1); a < s.ayah; a++) miss.push(a);
      const a0 = p.last + 6;
      const b0 = s.first - 6;
      const span = Math.max(miss.length * 4, b0 - a0);
      miss.forEach((a, j) => {
        const first = Math.round(a0 + (span * j) / miss.length) + 2;
        const last = Math.round(a0 + (span * (j + 1)) / miss.length) - 2;
        out.push({ surah: s.surah, ayah: a, first, last, score: -99, letters: 0, skipped: 0, heard: false, restart: -1, words: [] });
      });
    }
    if (!p || order(s) > order(p)) out.push(s);
  }
  if (!out.length) return null;

  // ——— Coupures dans les silences ———
  const sorted = Float32Array.from(em.rms).sort();
  const hi = sorted[Math.floor(em.frames * 0.8)];
  const th = Math.max(sorted[Math.floor(em.frames * 0.05)] * 2, hi * 0.08);
  // Basmala dite très bas, que le modèle n'a pas lue : la voix (≥ 0,8 s) avant le verset 1 est la basmala
  {
    const s0 = out[0];
    if (s0.ayah === 1 && s0.surah !== 1 && s0.surah !== 9 && s0.first > 50) {
      let a = -1;
      let b = -1;
      let n = 0;
      for (let f = Math.max(0, before + 1); f < s0.first - 10; f++)
        if (em.rms[f] >= th) {
          if (a < 0) a = f;
          b = f;
          n++;
        }
      if (n >= 40) out.unshift({ surah: s0.surah, ayah: 0, first: a, last: b, score: -1, letters: 0, skipped: 0, heard: true, restart: -1, words: [] });
    }
  }
  /** Début du verset `s` après la dernière lettre `pe` du précédent : 0,35 s avant la voix (au plus la moitié du silence) */
  const cutBefore = (pe: number, first: number): { cut: number; pause: number } => {
    const [ga, gl] = silenceIn(em.rms, th, hi, Math.max(0, pe + 1), Math.max(0, first));
    if (gl >= 4) {
      const voice = (ga + gl) * FR;
      return { cut: voice - Math.min((gl * FR) / 2, 0.35), pause: gl * FR };
    }
    // Sans silence : entre les deux lettres ; au tout début du fichier, 0,35 s avant la première lettre
    if (pe < 0) return { cut: Math.max(0, first * FR - 0.35), pause: 0 };
    return { cut: ((pe + 1 + first) / 2) * FR, pause: 0 };
  };

  const verses: VerseSegment[] = [];
  const doubt: number[] = [];
  out.forEach((s, i) => {
    const prev = out[i - 1];
    const { cut, pause } = cutBefore(prev ? prev.last : before, s.first);
    if (prev) {
      // Début interrompu puis repris : le début avorté n'appartient à aucun des deux versets
      const pv = verses[verses.length - 1];
      pv.end = s.restart >= 0 ? Math.min(cut, Math.max(pv.start + 0.05, s.restart * FR - 0.1)) : cut;
    }
    const conf = s.heard ? Math.max(0, Math.min(1, 1 + s.score / 2.5 - (s.letters ? s.skipped / s.letters : 0))) : 0;
    const v: VerseSegment = {
      surah: s.surah,
      ayah: s.ayah,
      start: Math.round(cut * 1000) / 1000,
      end: 0,
      confidence: Math.round(conf * 100) / 100,
      method: pause ? 'pause' : 'estimate',
      heard: heardText(em, rt.tokens, s.first, s.last),
    };
    verses.push(v);
    const boundary = !!prev || before >= 0;
    if ((boundary && !pause) || !s.heard || s.score < -1.5 || s.skipped >= 3) doubt.push(i);
  });
  // Fin du dernier verset : fin de la voix + 0,3 s
  {
    const s = out[out.length - 1];
    let f = s.last;
    while (f < em.frames - 1 && em.rms[f] >= th) f++;
    verses[verses.length - 1].end = Math.min(duration, Math.round((f * FR + 0.3) * 1000) / 1000);
  }
  // Minutage des mots tiré de l'alignement
  out.forEach((s, i) => {
    if (!s.heard || s.score < -2 || !s.words.length || s.restart >= 0) return;
    verses[i].words = wordTimings(q.displayWords(s.surah, s.ayah), s.words, verses[i], q, s);
  });

  // ——— Contrôle des débuts douteux par wav2vec2 ———
  let checked = 0;
  let changed = 0;
  if (doubt.length && ctx.ctc) {
    ctx.progress('ctc', 0, 'Contrôle des débuts douteux');
    try {
      const r = await confirmStarts(pcm, q, out, verses, doubt, em, th, hi, ctx);
      checked = r.checked;
      changed = r.changed;
    } catch (e) {
      if (ctx.signal.aborted) throw e;
      for (const i of doubt) verses[i].check = true;
    }
  } else for (const i of doubt) if (!out[i].heard || verses[i].method === 'estimate') verses[i].check = true;

  const chunks: ChunkInfo[] = em.chunks.map((c) => {
    const inside = out.filter((s) => s.heard && s.last >= c.from && s.first < c.to);
    const a = inside[0];
    const b = inside[inside.length - 1];
    return { start: c.from * FR, end: c.to * FR, text: c.text, from: a ? [a.surah, a.ayah, 0] : null, to: b ? [b.surah, b.ayah, 0] : null, cost: 0 };
  });
  return { verses, chunks, score: path.score, checked, changed };
}

function heardText(em: NoorEmissions, tokens: string[], a: number, b: number): string {
  let text = '';
  let prev = 0;
  for (let f = Math.max(0, a - 2); f <= Math.min(em.frames - 1, b + 2); f += 2) {
    let m = 0;
    for (let v = 1; v < em.vocab; v++) if (em.logp[f * em.vocab + v] > em.logp[f * em.vocab + m]) m = v;
    if (m && m !== prev) text += tokens[m] === '▁' ? ' ' : tokens[m];
    prev = m;
  }
  return text.replace(/\s+/g, ' ').trim();
}

function wordTimings(display: string[], frames: [number, number][], v: VerseSegment, q: QuranText, s: Seg): WordTiming[] {
  const r = (t: number) => Math.round(t * 1000) / 1000;
  const words = frames.map(([a, b], k) => ({
    w: display[k] ?? q.words[q.verseStart.get(key(s.surah, s.ayah))! + k]?.w ?? '',
    start: a < 0 ? -1 : r(a * FR),
    end: b < 0 ? -1 : r((b + 1) * FR),
  }));
  words.forEach((w, k) => {
    if (w.start >= 0) return;
    const prev = words[k - 1];
    const next = words.slice(k + 1).find((x) => x.start >= 0);
    w.start = prev ? prev.end : v.start;
    w.end = next ? next.start : w.start;
  });
  return words;
}

/**
 * Le gros modèle wav2vec2 écoute ±2,6 s autour de chaque début douteux (fenêtres voisines regroupées,
 * texte limité à 25 mots de part et d'autre). S'il est sûr et en désaccord (> 0,36 s), son placement
 * l'emporte ; s'il n'est pas sûr, le verset est marqué à vérifier.
 */
async function confirmStarts(pcm: Float32Array, q: QuranText, segs: Seg[], verses: VerseSegment[], doubt: number[], em: NoorEmissions, th: number, hi: number, ctx: FastContext) {
  const rt = await loadCtc(ctx.cacheDir);
  const H = 2.6;
  const duration = pcm.length / SAMPLE_RATE;
  const windows: { from: number; to: number; list: number[] }[] = [];
  for (const i of doubt) {
    const t = segs[i].first * FR;
    const from = Math.max(0, t - H);
    const to = Math.min(duration, t + H);
    const last = windows[windows.length - 1];
    if (last && from <= last.to && to - last.from <= 22) {
      last.to = to;
      last.list.push(i);
    } else windows.push({ from, to, list: [i] });
  }
  let checked = 0;
  let changed = 0;
  let done = 0;
  for (const w of windows) {
    if (ctx.signal.aborted) throw new Error('Annulé');
    const starts = w.list.map((i) => q.verseStart.get(key(segs[i].surah, segs[i].ayah))!);
    // Le verset précédent est souvent la basmala ou un verset d'une autre sourate : texte pris dans l'ordre du Coran
    const from = Math.max(0, Math.min(...starts) - 25);
    const to = Math.min(q.words.length, Math.max(...starts) + 25);
    const em2 = await runCached(rt, pcm.slice(Math.floor(w.from * SAMPLE_RATE), Math.ceil(w.to * SAMPLE_RATE)), ctx.cacheDir);
    const al = forcedAlign(rt, em2, q, from, to, true);
    const sure = !!al && al.score > -2.5;
    const pos = new Map(al ? al.words.map((x) => [x.word, x]) : []);
    for (const i of w.list) {
      checked++;
      const s = segs[i];
      const v = verses[i];
      const A = pos.get(q.verseStart.get(key(s.surah, s.ayah))!);
      // Mot précédent dans l'ordre du texte (basmala comprise)
      const P = pos.get(q.verseStart.get(key(s.surah, s.ayah))! - 1);
      const edge = 0.5;
      if (!sure || !A || A.start < 0 || A.start * CTC_FRAME < edge || (al!.frames - A.start) * CTC_FRAME < edge) {
        v.check = true;
        continue;
      }
      const t2 = w.from + A.start * CTC_FRAME;
      const d = t2 - s.first * FR;
      if (d >= -0.05 && d <= 0.36) {
        // Les deux modèles concordent
        if (v.method === 'estimate') v.method = 'ctc';
        continue;
      }
      const pe = P && P.end >= 0 ? Math.round((w.from + (P.end + 1) * CTC_FRAME) / FR) - 1 : Math.round(t2 / FR) - 1;
      const f2 = Math.round(t2 / FR);
      const [ga, gl] = silenceIn(em.rms, th, hi, Math.max(0, pe + 1), Math.max(0, f2));
      const cut = gl >= 4 ? (ga + gl) * FR - Math.min((gl * FR) / 2, 0.35) : ((pe + 1 + f2) / 2) * FR;
      const old = v.start;
      v.start = Math.round(cut * 1000) / 1000;
      if (i > 0 && Math.abs(verses[i - 1].end - old) < 0.002) verses[i - 1].end = v.start;
      v.method = 'ctc';
      if (al!.score < -0.8) v.check = true;
      // Les mots de part et d'autre de la frontière ne sont plus sûrs : recalculés plus tard
      v.words = undefined;
      if (i > 0) verses[i - 1].words = undefined;
      changed++;
    }
    done++;
    ctx.progress('ctc', done / windows.length, `Contrôle ${done}/${windows.length}`);
  }
  return { checked, changed };
}
