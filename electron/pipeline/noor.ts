/**
 * Petit modèle de reconnaissance de Noor (zipformer CTC, 31 symboles : 29 lettres, blanc, séparateur ;
 * trames de 40 ms ; licence MIT, models/noor-ctc). Il ne transcrit pas librement : il donne, toutes les
 * 20 ms, la probabilité de chaque lettre, que l'alignement (fast.ts) confronte au texte connu du Coran.
 *
 * L'audio est découpé en morceaux de 4 à 10 s coupés dans les silences : sur des fenêtres plus longues,
 * le modèle perd des mots. Chaque morceau reçoit un peu de contexte de part et d'autre.
 */
import fs from 'node:fs';
import path from 'node:path';
import { bundledModelsDir } from './models';

type Ort = typeof import('onnxruntime-node');

export const NOOR_DIR = 'noor-ctc';
/** Trame des probabilités rendues (s) : celles du modèle (40 ms) sont dédoublées */
export const NOOR_FRAME = 0.02;
const HOP = 320; // 20 ms à 16 kHz

export interface NoorRuntime {
  session: import('onnxruntime-node').InferenceSession;
  ort: Ort;
  tokens: string[];
  vocab: number;
}

let loading: Promise<NoorRuntime> | null = null;

export function noorAvailable(): boolean {
  return fs.existsSync(path.join(bundledModelsDir(), NOOR_DIR, 'model.int8.onnx'));
}

export function loadNoor(): Promise<NoorRuntime> {
  if (loading) return loading;
  loading = (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ort = require('onnxruntime-node') as Ort;
    const dir = path.join(bundledModelsDir(), NOOR_DIR);
    const tokens = fs
      .readFileSync(path.join(dir, 'tokens.txt'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.split(' ')[0]);
    const session = await ort.InferenceSession.create(path.join(dir, 'model.int8.onnx'), {
      executionProviders: ['cpu'],
      intraOpNumThreads: 0,
      graphOptimizationLevel: 'all',
    });
    return { session, ort, tokens, vocab: tokens.length };
  })();
  loading.catch(() => (loading = null));
  return loading;
}

// ——— Spectrogramme log-mel (même calcul que Kaldi / k2 : fenêtre de Povey, préaccentuation 0,97, 80 bandes) ———

const N_FFT = 512;
const WIN = 400;
const window = new Float64Array(WIN).map((_, i) => Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)), 0.85));
const melScale = (f: number) => 1127 * Math.log(1 + f / 700);
const filters: [number, number][][] = (() => {
  const lo = melScale(20);
  const hi = melScale(7600);
  const d = (hi - lo) / 81;
  const out: [number, number][][] = [];
  for (let m = 0; m < 80; m++) {
    const l = lo + m * d;
    const c = l + d;
    const r = c + d;
    const bins: [number, number][] = [];
    for (let k = 0; k < N_FFT / 2; k++) {
      const x = melScale((k * 16000) / N_FFT);
      if (x > l && x < r) bins.push([k, x <= c ? (x - l) / d : (r - x) / d]);
    }
    out.push(bins);
  }
  return out;
})();
const bitrev = (() => {
  const r = new Uint16Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) {
    let x = 0;
    for (let b = 0; b < 9; b++) if ((i >> b) & 1) x |= 1 << (8 - b);
    r[i] = x;
  }
  return r;
})();
const cosT = new Float64Array(N_FFT / 2).map((_, i) => Math.cos((2 * Math.PI * i) / N_FFT));
const sinT = new Float64Array(N_FFT / 2).map((_, i) => -Math.sin((2 * Math.PI * i) / N_FFT));

function fbank(a: Float32Array): { feats: Float32Array; frames: number } {
  const T = Math.floor((a.length + 80) / 160);
  const out = new Float32Array(T * 80);
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  const x = new Float64Array(WIN);
  for (let t = 0; t < T; t++) {
    const s = t * 160 + 80 - 200;
    let mean = 0;
    for (let i = 0; i < WIN; i++) {
      let j = s + i;
      while (j < 0 || j >= a.length) j = j < 0 ? -j - 1 : 2 * a.length - 1 - j;
      x[i] = a[j];
      mean += x[i];
    }
    mean /= WIN;
    for (let i = 0; i < WIN; i++) x[i] -= mean;
    for (let i = WIN - 1; i > 0; i--) x[i] -= 0.97 * x[i - 1];
    x[0] -= 0.97 * x[0];
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WIN; i++) re[bitrev[i]] = x[i] * window[i];
    for (let L = 2; L <= N_FFT; L <<= 1) {
      const h = L >> 1;
      const step = N_FFT / L;
      for (let i = 0; i < N_FFT; i += L)
        for (let j = 0; j < h; j++) {
          const c = cosT[j * step];
          const q = sinT[j * step];
          const u = i + j;
          const v = u + h;
          const tr = re[v] * c - im[v] * q;
          const ti = re[v] * q + im[v] * c;
          re[v] = re[u] - tr;
          im[v] = im[u] - ti;
          re[u] += tr;
          im[u] += ti;
        }
    }
    for (let m = 0; m < 80; m++) {
      let e = 0;
      for (const [k, w] of filters[m]) e += w * (re[k] * re[k] + im[k] * im[k]);
      out[t * 80 + m] = Math.log(Math.max(e, 1.1920929e-7));
    }
  }
  return { feats: out, frames: T };
}

/** Générateur pseudo-aléatoire à graine fixe : même bruit de remplissage à chaque analyse (résultats reproductibles) */
function noise(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

export interface NoorEmissions {
  /** Log-probabilités, `frames` × `vocab`, une ligne toutes les 20 ms */
  logp: Float32Array;
  /** Niveau (RMS) de chaque trame de 20 ms */
  rms: Float32Array;
  frames: number;
  vocab: number;
  /** Morceaux passés au modèle (trames) et texte lu (lettres les plus probables) */
  chunks: { from: number; to: number; text: string }[];
}

export async function noorEmissions(rt: NoorRuntime, a: Float32Array, signal?: AbortSignal, progress?: (f: number) => void): Promise<NoorEmissions> {
  const V = rt.vocab;
  const F = Math.floor(a.length / HOP);
  const logp = new Float32Array(F * V).fill(-20);
  for (let f = 0; f < F; f++) logp[f * V] = -0.01;
  const rms = new Float32Array(F);
  for (let f = 0; f < F; f++) {
    let e = 0;
    for (let i = 0; i < HOP; i++) e += a[f * HOP + i] ** 2;
    rms[f] = Math.sqrt(e / HOP);
  }
  // Niveau lissé sur ±160 ms, pour couper les morceaux dans les silences
  const sm = new Float32Array(F);
  for (let f = 0; f < F; f++) {
    let e = 0;
    let n = 0;
    for (let g = Math.max(0, f - 8); g <= Math.min(F - 1, f + 8); g++) ((e += rms[g]), n++);
    sm[f] = e / n;
  }
  const level = F ? Float32Array.from(sm).sort()[Math.floor(F * 0.7)] : 0;
  const quiet = level * 0.12;
  const MIN = 200;
  const MAX = 500;
  const cuts = [0];
  while (F - cuts[cuts.length - 1] > MAX) {
    const c0 = cuts[cuts.length - 1];
    let q = -1;
    for (let f = c0 + MIN; f < Math.min(F, c0 + MAX); f++) if (sm[f] < quiet && (q < 0 || sm[f] < sm[q] * 0.7)) q = f;
    if (q < 0) {
      q = c0 + MIN;
      for (let f = q; f < Math.min(F, c0 + MAX); f++) if (sm[f] < sm[q]) q = f;
    }
    cuts.push(q);
  }
  cuts.push(F);

  const PAD = 25;
  const rand = noise(12345);
  const chunks: NoorEmissions['chunks'] = [];
  for (let ci = 0; ci + 1 < cuts.length; ci++) {
    if (signal?.aborted) throw new Error('Annulé');
    const c0 = cuts[ci];
    const c1 = cuts[ci + 1];
    // Contexte : court si le bord est un silence, plus long s'il coupe la voix
    const l0 = Math.max(0, c0 - (sm[c0] < quiet ? 10 : 75));
    const l1 = Math.min(F, c1 + (c1 >= F || sm[c1] < quiet ? 10 : 50));
    const x = a.subarray(l0 * HOP, l1 * HOP);
    if (x.length < 3200) continue;
    const y = new Float32Array(x.length + PAD * 2 * HOP);
    y.set(x, PAD * HOP);
    for (let i = 0; i < PAD * HOP; i++) {
      y[i] = rand() * 2e-4;
      y[y.length - 1 - i] = rand() * 2e-4;
    }
    const { feats, frames } = fbank(y);
    const r = await rt.session.run({
      x: new rt.ort.Tensor('float32', feats, [1, frames, 80]),
      x_lens: new rt.ort.Tensor('int64', BigInt64Array.from([BigInt(frames)]), [1]),
    });
    const out = r['log_probs'];
    const lp = out.data as Float32Array;
    const To = out.dims[1] as number;
    for (let f = c0; f < c1; f++) {
      const t = Math.min(To - 1, (f - l0 + PAD) >> 1);
      logp.set(lp.subarray(t * V, (t + 1) * V), f * V);
    }
    // Texte lu : lettre la plus probable de chaque trame du morceau, répétitions et blancs retirés
    let text = '';
    let prev = 0;
    for (let f = c0; f < c1; f += 2) {
      let m = 0;
      for (let v = 1; v < V; v++) if (logp[f * V + v] > logp[f * V + m]) m = v;
      if (m && m !== prev) text += rt.tokens[m] === '▁' ? ' ' : rt.tokens[m];
      prev = m;
    }
    chunks.push({ from: c0, to: c1, text: text.replace(/\s+/g, ' ').trim() });
    progress?.((ci + 1) / (cuts.length - 1));
  }
  return { logp, rms, frames: F, vocab: V, chunks };
}
