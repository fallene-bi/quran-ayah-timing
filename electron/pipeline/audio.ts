/**
 * Audio : décodage par ffmpeg (16 kHz mono float32, format attendu par Whisper), repérage des
 * pauses par l'énergie, regroupement de la parole en morceaux à transcrire, export des versets.
 */
import { spawn } from 'node:child_process';
import type { OutputFormat } from '../../shared/types';

export const SAMPLE_RATE = 16000;
/** Durée d'une trame d'analyse d'énergie (s) */
export const FRAME = 0.02;

/** Chemin de ffmpeg (hors de l'archive asar une fois l'application empaquetée) */
export function ffmpegPath(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const p = require('ffmpeg-static') as string;
  return p.replace('app.asar', 'app.asar.unpacked');
}

export function runFfmpeg(args: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const abort = () => proc.kill();
    signal?.addEventListener('abort', abort);
    proc.stdout.on('data', (d: Buffer) => out.push(d));
    proc.stderr.on('data', (d: Buffer) => err.push(d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(new Error('Annulé'));
      else if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(Buffer.concat(err).toString().trim() || `ffmpeg a échoué (code ${code})`));
    });
  });
}

export async function decodePcm(file: string, signal?: AbortSignal): Promise<Float32Array> {
  const buf = await runFfmpeg(['-i', file, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-'], signal);
  // Copie alignée (le Buffer peut commencer à un décalage non multiple de 4)
  const pcm = new Float32Array(buf.length >> 2);
  new Uint8Array(pcm.buffer).set(buf.subarray(0, pcm.length * 4));
  return pcm;
}

/** Énergie de chaque trame, en dB */
export function frameEnergy(pcm: Float32Array): Float32Array {
  const size = Math.round(FRAME * SAMPLE_RATE);
  const n = Math.floor(pcm.length / size);
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * size, end = i + size; i < end; i++) sum += pcm[i] * pcm[i];
    db[f] = 10 * Math.log10(sum / size + 1e-10);
  }
  return db;
}

/** Enveloppe réduite à `count` points (0-1) pour la forme d'onde */
export function peaks(pcm: Float32Array, count: number): number[] {
  const step = Math.max(1, Math.floor(pcm.length / count));
  const out: number[] = [];
  let max = 1e-6;
  for (let i = 0; i + step <= pcm.length; i += step) {
    let m = 0;
    for (let j = i; j < i + step; j += 4) m = Math.max(m, Math.abs(pcm[j]));
    out.push(m);
    max = Math.max(max, m);
  }
  return out.map((v) => Math.round((v / max) * 1000) / 1000);
}

export interface Region {
  start: number;
  end: number;
}

/**
 * Zones de parole séparées par des pauses d'au moins `minPause` secondes. Le seuil s'adapte au
 * fichier : entre le bruit de fond (10e centile) et le niveau de la voix (90e centile).
 */
export function speechRegions(db: Float32Array, minPause: number): Region[] {
  if (!db.length) return [];
  const sorted = Float32Array.from(db).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const voice = sorted[Math.floor(sorted.length * 0.9)];
  const threshold = floor + Math.max(6, (voice - floor) * 0.3);
  // Lissage léger : une trame forte isolée (clic) ne coupe pas une pause
  const loud = (f: number) => db[f] > threshold && ((db[f - 1] ?? -200) > threshold || (db[f + 1] ?? -200) > threshold);
  const minFrames = Math.round(minPause / FRAME);
  const regions: Region[] = [];
  let start = -1;
  let silent = 0;
  for (let f = 0; f < db.length; f++) {
    if (loud(f)) {
      if (start < 0) start = f;
      silent = 0;
    } else if (start >= 0) {
      silent++;
      if (silent >= minFrames) {
        regions.push({ start: start * FRAME, end: (f - silent + 1) * FRAME });
        start = -1;
        silent = 0;
      }
    }
  }
  if (start >= 0) regions.push({ start: start * FRAME, end: (db.length - silent) * FRAME });
  // Les bruits très courts (< 0,15 s) ne sont pas de la parole
  return regions.filter((r) => r.end - r.start >= 0.15);
}

/** Morceau envoyé au modèle : plusieurs zones de parole, coupé uniquement sur des pauses */
export interface Chunk {
  start: number;
  end: number;
  regions: Region[];
}

/**
 * Regroupe les zones de parole en morceaux d'au plus `maxLen` secondes (Whisper lit 30 s au plus).
 * Une pause longue (≥ `breakPause`) ferme toujours le morceau : c'est souvent une fin de verset.
 * Une zone trop longue sans pause est coupée au point le plus faible.
 */
export function buildChunks(regions: Region[], db: Float32Array, maxLen = 24, breakPause = 0.7): Chunk[] {
  const split: Region[] = [];
  for (const r of regions) {
    let cur = r;
    while (cur.end - cur.start > maxLen) {
      const cut = quietestPoint(db, cur.start + maxLen * 0.5, cur.start + maxLen * 0.95);
      split.push({ start: cur.start, end: cut });
      cur = { start: cut, end: cur.end };
    }
    split.push(cur);
  }
  const chunks: Chunk[] = [];
  for (const r of split) {
    const last = chunks[chunks.length - 1];
    if (last && r.end - last.start <= maxLen && r.start - last.end < breakPause) {
      last.end = r.end;
      last.regions.push(r);
    } else {
      chunks.push({ start: r.start, end: r.end, regions: [r] });
    }
  }
  return chunks;
}

/** Instant le plus calme entre `from` et `to` (s) */
export function quietestPoint(db: Float32Array, from: number, to: number): number {
  const a = Math.max(0, Math.floor(from / FRAME));
  const b = Math.min(db.length - 1, Math.ceil(to / FRAME));
  let best = a;
  for (let f = a; f <= b; f++) if (db[f] < db[best]) best = f;
  return (best + 0.5) * FRAME;
}

export interface CutOptions {
  format: OutputFormat;
  bitrate: number;
  fadeMs: number;
  title?: string;
  album?: string;
  track?: number;
}

/** Extrait [start, end] de `input` vers `output` (réencodé pour une coupe exacte à l'échantillon) */
export function cutSegment(input: string, output: string, start: number, end: number, o: CutOptions, signal?: AbortSignal) {
  const dur = Math.max(0.05, end - start);
  const fade = Math.min(o.fadeMs / 1000, dur / 4);
  const args = ['-y', '-ss', start.toFixed(3), '-t', dur.toFixed(3), '-i', input, '-vn', '-map_metadata', '-1'];
  if (fade > 0) args.push('-af', `afade=t=in:d=${fade.toFixed(3)},afade=t=out:st=${(dur - fade).toFixed(3)}:d=${fade.toFixed(3)}`);
  const codec: Record<OutputFormat, string[]> = {
    mp3: ['-c:a', 'libmp3lame', '-b:a', `${o.bitrate}k`, '-id3v2_version', '3'],
    m4a: ['-c:a', 'aac', '-b:a', `${o.bitrate}k`, '-movflags', '+faststart'],
    ogg: ['-c:a', 'libopus', '-b:a', `${o.bitrate}k`],
    wav: ['-c:a', 'pcm_s16le'],
  };
  args.push(...codec[o.format]);
  if (o.title) args.push('-metadata', `title=${o.title}`);
  if (o.album) args.push('-metadata', `album=${o.album}`);
  if (o.track) args.push('-metadata', `track=${o.track}`);
  args.push(output);
  return runFfmpeg(args, signal);
}
