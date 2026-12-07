/**
 * Alignement forcé (CTC) : modèle wav2vec2 affiné sur des récitations du Coran
 * (rabah2026/wav2vec2-large-xlsr-53-arabic-quran-v_final, Apache 2.0, version ONNX
 * mostafanewir70/quran-recitation-ctc-onnx). Il donne, toutes les 20 ms, la probabilité de chaque
 * lettre ; connaissant le texte exact d'un morceau, on retrouve par Viterbi la trame de début et de
 * fin de chaque lettre, donc de chaque mot, sans dépendre des pauses.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { QuranText } from './quran';
import { useModel } from './models';

export const CTC_MODEL = 'mostafanewir70/quran-recitation-ctc-onnx';
export const CTC_FRAME = 0.02;

interface CtcRuntime {
  run(audio: Float32Array): Promise<{ logp: Float32Array; frames: number; vocab: number }>;
  /** Jeton(s) acceptés pour chaque lettre normalisée */
  letterTokens: Map<string, number[]>;
  /** Jetons sans durée propre (silence, séparateur, harakat, hamza) */
  blankTokens: number[];
}

let loading: Promise<CtcRuntime> | null = null;

export function loadCtc(cacheDir: string, progress?: (fraction: number) => void): Promise<CtcRuntime> {
  if (loading) return loading;
  loading = (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const T = require('@huggingface/transformers') as typeof import('@huggingface/transformers', { with: { 'resolution-mode': 'require' } });
    useModel(T, CTC_MODEL, cacheDir);
    const files = new Map<string, { loaded: number; total: number }>();
    const progress_callback = (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status === 'progress' && p.file && p.total) {
        files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
        let a = 0;
        let b = 0;
        files.forEach((f) => ((a += f.loaded), (b += f.total)));
        progress?.(b ? a / b : 0);
      }
    };
    const processor = await T.AutoProcessor.from_pretrained(CTC_MODEL, { progress_callback });
    const tokenizer = await T.AutoTokenizer.from_pretrained(CTC_MODEL, { progress_callback });
    const model = await T.AutoModelForCTC.from_pretrained(CTC_MODEL, { dtype: 'q4', device: 'cpu', progress_callback });
    const vocab = (tokenizer as unknown as { get_vocab(): Map<string, number> }).get_vocab();
    const id = (t: string) => vocab.get(t);
    const ids = (chars: string) => [...chars].map(id).filter((x): x is number => x !== undefined);
    const letterTokens = new Map<string, number[]>();
    for (const [token, n] of vocab) if ([...token].length === 1) letterTokens.set(token, [n]);
    // Les lettres normalisées (quran.ts) acceptent toutes leurs graphies
    letterTokens.set('ا', ids('اأإآٱ'));
    letterTokens.set('ي', ids('يىئ'));
    letterTokens.set('ه', ids('هة'));
    letterTokens.set('و', ids('وؤ'));
    const blankTokens = [0, ...ids('|-ـًٌٍَُِّْٰٓۥۦء')];
    return {
      letterTokens,
      blankTokens,
      async run(audio: Float32Array) {
        const out = await model(await processor(audio));
        const [, frames, V] = out.logits.dims as number[];
        const raw = out.logits.data as Float32Array;
        const logp = new Float32Array(frames * V);
        for (let f = 0; f < frames; f++) {
          let max = -Infinity;
          for (let v = 0; v < V; v++) max = Math.max(max, raw[f * V + v]);
          let sum = 0;
          for (let v = 0; v < V; v++) sum += Math.exp(raw[f * V + v] - max);
          const lse = max + Math.log(sum);
          for (let v = 0; v < V; v++) logp[f * V + v] = raw[f * V + v] - lse;
        }
        return { logp, frames, vocab: V };
      },
    };
  })();
  loading.catch(() => (loading = null));
  return loading;
}

const logSumExp = (values: number[]) => {
  const m = Math.max(...values);
  return m === -Infinity ? m : m + Math.log(values.reduce((s, v) => s + Math.exp(v - m), 0));
};

export interface WordSpan {
  /** Index global du mot dans le Coran */
  word: number;
  /** Trames de début et de fin (incluses), -1 si le mot n'a pu être placé */
  start: number;
  end: number;
}

export interface CtcAlignment {
  words: WordSpan[];
  /** Probabilité moyenne (log) des lettres placées : proche de 0 = alignement sûr */
  score: number;
  /** Lettres sautées (texte attendu non entendu) */
  skipped: number;
  frames: number;
}

const SKIP_PENALTY = -9;

/**
 * Viterbi CTC sur les lettres des mots [from, to) du Coran. États : blanc / lettre alternés ;
 * une lettre peut être sautée (pénalité) pour tolérer une différence d'orthographe.
 * `freeEdges` : l'extrait peut commencer et finir n'importe où dans le texte (fenêtre audio découpée
 * au milieu de la récitation, texte fourni un peu plus large) ; les mots hors de l'extrait restent à -1.
 */
export function forcedAlign(
  rt: CtcRuntime,
  em: { logp: Float32Array; frames: number; vocab: number },
  q: QuranText,
  from: number,
  to: number,
  freeEdges = false,
): CtcAlignment | null {
  const letters: { tokens: number[]; word: number }[] = [];
  for (let k = from; k < to; k++) {
    for (const ch of q.words[k].w) {
      const tokens = rt.letterTokens.get(ch);
      if (tokens?.length) letters.push({ tokens, word: k });
    }
  }
  const L = letters.length;
  const F = em.frames;
  const V = em.vocab;
  if (!L || (!freeEdges && F < L)) return null;
  // Probabilité de chaque état (blanc commun, lettres) à chaque trame
  const blank = new Float32Array(F);
  const letter = new Float32Array(F * L);
  for (let f = 0; f < F; f++) {
    const row = f * V;
    blank[f] = logSumExp(rt.blankTokens.map((t) => em.logp[row + t]));
    for (let i = 0; i < L; i++) {
      const tk = letters[i].tokens;
      letter[f * L + i] = tk.length === 1 ? em.logp[row + tk[0]] : logSumExp(tk.map((t) => em.logp[row + t]));
    }
  }
  const S = 2 * L + 1;
  const emit = (f: number, s: number) => (s % 2 === 0 ? blank[f] : letter[f * L + (s - 1) / 2]);
  let prev = new Float64Array(S).fill(-Infinity);
  let cur = new Float64Array(S);
  const back = new Uint8Array(F * S); // 0 rester, 1 depuis s-1, 2 depuis s-2, 3 depuis s-3, 4 depuis s-4
  if (freeEdges) for (let s = 0; s < S; s++) prev[s] = emit(0, s);
  else {
    prev[0] = emit(0, 0);
    prev[1] = emit(0, 1);
  }
  for (let f = 1; f < F; f++) {
    for (let s = 0; s < S; s++) {
      let best = prev[s];
      let move = 0;
      if (s >= 1 && prev[s - 1] > best) ((best = prev[s - 1]), (move = 1));
      const isLetter = s % 2 === 1;
      if (isLetter && s >= 3) {
        const i = (s - 1) / 2;
        // Saut du blanc entre deux lettres différentes
        if (letters[i].tokens[0] !== letters[i - 1].tokens[0] && prev[s - 2] > best) ((best = prev[s - 2]), (move = 2));
      }
      // Saut d'une lettre (depuis la lettre précédente-1)
      if (s >= 3 && (s - 3) % 2 === 1 && prev[s - 3] + SKIP_PENALTY > best) ((best = prev[s - 3] + SKIP_PENALTY), (move = 3));
      if (isLetter && s >= 4 && prev[s - 4] + SKIP_PENALTY > best) ((best = prev[s - 4] + SKIP_PENALTY), (move = 4));
      cur[s] = best + emit(f, s);
      back[f * S + s] = move;
    }
    [prev, cur] = [cur, prev];
  }
  let s = prev[S - 1] >= prev[S - 2] ? S - 1 : S - 2;
  if (freeEdges) for (let k = 0; k < S; k++) if (prev[k] > prev[s]) s = k;
  const firstFrame = new Int32Array(L).fill(-1);
  const lastFrame = new Int32Array(L).fill(-1);
  let total = 0;
  let count = 0;
  let skipped = 0;
  for (let f = F - 1; f >= 0; f--) {
    if (s % 2 === 1) {
      const i = (s - 1) / 2;
      if (lastFrame[i] < 0) lastFrame[i] = f;
      firstFrame[i] = f;
      total += letter[f * L + i];
      count++;
    }
    const move = back[f * S + s];
    if (move >= 3) skipped++;
    s -= move;
    if (s < 0) break;
  }
  const words: WordSpan[] = [];
  for (let k = from; k < to; k++) words.push({ word: k, start: -1, end: -1 });
  letters.forEach((l, i) => {
    if (firstFrame[i] < 0) return;
    const w = words[l.word - from];
    if (w.start < 0 || firstFrame[i] < w.start) w.start = firstFrame[i];
    if (lastFrame[i] > w.end) w.end = lastFrame[i];
  });
  return { words, score: count ? total / count : -Infinity, skipped, frames: F };
}

const CTC_CACHE_MAX = 400 * 1024 * 1024;

/**
 * Sortie du modèle CTC pour un extrait, gardée sur disque (clé : empreinte des échantillons) :
 * réanalyser, recalculer les mots ou corriger un verset ne repasse pas le modèle sur le même audio.
 */
export async function runCached(rt: CtcRuntime, audio: Float32Array, cacheDir: string): Promise<{ logp: Float32Array; frames: number; vocab: number }> {
  const dir = path.join(cacheDir, 'ctc');
  const hash = createHash('sha1').update(Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)).digest('hex').slice(0, 24);
  const file = path.join(dir, `${hash}.bin`);
  try {
    const buf = fs.readFileSync(file);
    const frames = buf.readUInt32LE(0);
    const vocab = buf.readUInt32LE(4);
    const logp = new Float32Array(buf.buffer.slice(buf.byteOffset + 8, buf.byteOffset + 8 + frames * vocab * 4));
    if (logp.length === frames * vocab) return { logp, frames, vocab };
  } catch {
    /* pas encore calculé */
  }
  const em = await rt.run(audio);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const head = Buffer.alloc(8);
    head.writeUInt32LE(em.frames, 0);
    head.writeUInt32LE(em.vocab, 4);
    fs.writeFileSync(file, Buffer.concat([head, Buffer.from(em.logp.buffer, em.logp.byteOffset, em.logp.byteLength)]));
    pruneCache(dir);
  } catch {
    /* cache facultatif */
  }
  return em;
}

/** Garde le cache sous CTC_CACHE_MAX en retirant les entrées les plus anciennes */
function pruneCache(dir: string) {
  const list = fs.readdirSync(dir).map((name) => {
    const st = fs.statSync(path.join(dir, name));
    return { name, size: st.size, t: st.mtimeMs };
  });
  let total = list.reduce((a, b) => a + b.size, 0);
  if (total <= CTC_CACHE_MAX) return;
  for (const e of list.sort((a, b) => a.t - b.t)) {
    fs.rmSync(path.join(dir, e.name), { force: true });
    total -= e.size;
    if (total <= CTC_CACHE_MAX * 0.8) break;
  }
}
