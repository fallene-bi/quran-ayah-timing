/** Export des versets d'un fichier en fichiers séparés (ffmpeg, 3 en parallèle) */
import fs from 'node:fs';
import path from 'node:path';
import type { ExportRequest, ExportResult, ProgressExtra, SurahMeta, TimingFormat, VerseSegment } from '../shared/types';
import { cutSegment, loudnessGain, measureLoudness, silenceThreshold, type Loudness } from './pipeline/audio';

const pad = (n: number) => String(n).padStart(3, '0');

/** Caractères interdits dans un nom de fichier Windows */
const safe = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();

export function fileName(pattern: string, v: VerseSegment, meta: SurahMeta | undefined, source: string): string {
  return safe(
    pattern
      .replace(/\{sss\}/g, pad(v.surah))
      .replace(/\{aaa\}/g, pad(v.ayah))
      .replace(/\{s\}/g, String(v.surah))
      .replace(/\{a\}/g, String(v.ayah))
      .replace(/\{name\}/g, meta?.en ?? '')
      .replace(/\{file\}/g, path.parse(source).name),
  );
}

type Exported = VerseSegment & { withBasmala?: boolean };

/** Applique le choix pour la basmala : fichier à part (verset 0), collée au verset 1, ou retirée */
export function applyBasmala(verses: VerseSegment[], mode: ExportRequest['options']['basmala']): Exported[] {
  if (mode === 'separate') return verses;
  const out: Exported[] = [];
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    if (v.ayah !== 0) {
      out.push(v);
      continue;
    }
    const next = verses[i + 1];
    if (mode === 'withFirst' && next && next.surah === v.surah && next.ayah === 1) {
      out.push({ ...next, start: v.start, withBasmala: true, words: next.words && v.words ? [...v.words, ...next.words] : undefined });
      i++;
    }
  }
  return out;
}

export async function exportVerses(
  req: ExportRequest,
  meta: SurahMeta[],
  progress: (fraction: number, message: string, extra?: ProgressExtra) => void,
): Promise<ExportResult> {
  const o = req.options;
  const dir = o.subfolder ? path.join(o.outDir, safe(path.parse(req.path).name)) : o.outDir;
  fs.mkdirSync(dir, { recursive: true });
  const verses = applyBasmala(req.verses, o.basmala).filter((v) => v.end - v.start > 0.05);
  const files: ExportResult['files'] = [];
  const names = new Map<Exported, string>();
  const bases: Record<string, string> = {};
  for (const v of verses) {
    const base = fileName(o.pattern, v, meta[v.surah - 1], req.path);
    bases[`${v.surah}:${v.ayah}`] = base;
    names.set(v, o.unit === 'word' ? `${base}_${pad(1)}.${o.format}` : `${base}.${o.format}`);
  }
  const only = req.only ? new Set(req.only) : null;
  const todo = verses.filter((v) => !only || only.has(`${v.surah}:${v.ayah}`));

  /** Un morceau à découper : un verset entier, ou un mot */
  interface Piece {
    v: Exported;
    out: string;
    start: number;
    end: number;
    title: string;
    word?: number;
  }
  const pieces: Piece[] = [];
  for (const v of todo) {
    const m = meta[v.surah - 1];
    const label = v.ayah === 0 ? `${m?.en ?? v.surah} — Basmala` : `${m?.en ?? v.surah} ${v.surah}:${v.ayah}`;
    if (o.unit !== 'word') {
      pieces.push({ v, out: path.join(dir, names.get(v)!), start: v.start, end: v.end, title: label });
      continue;
    }
    // Mot par mot : chaque mot va du milieu du silence qui le précède au milieu de celui qui le suit
    const ws = v.words ?? [];
    ws.forEach((w, k) => {
      const prev = ws[k - 1];
      const next = ws[k + 1];
      const start = prev ? Math.max((prev.end + w.start) / 2, w.start - 0.15) : Math.max(v.start, w.start - 0.15);
      const end = next ? Math.min((w.end + next.start) / 2, w.end + 0.25) : Math.min(v.end, w.end + 0.25);
      if (end - start < 0.05) return;
      pieces.push({ v, out: path.join(dir, `${bases[`${v.surah}:${v.ayah}`]}_${pad(k + 1)}.${o.format}`), start, end, title: `${label} · ${k + 1} ${w.w}`, word: k + 1 });
    });
  }

  let wordFiles = 0;
  if (o.audio) {
    // Une seule mesure pour tout le fichier : les versets gardent entre eux les nuances du récitateur
    let level: Loudness | null = null;
    if (pieces.length && (o.loudness || o.trim)) {
      progress(0, 'Mesure du volume');
      level = await measureLoudness(req.path).catch(() => null);
    }
    const gainDb = level && o.loudness ? loudnessGain(level) : undefined;
    const trimDb = level && o.trim ? silenceThreshold(level) : undefined;
    let done = 0;
    let index = 0;
    const work = async () => {
      while (index < pieces.length) {
        const p = pieces[index++];
        const m = meta[p.v.surah - 1];
        await cutSegment(req.path, p.out, p.start, p.end, {
          format: o.format,
          bitrate: o.bitrate,
          // Un mot est court : fondu plus bref pour ne pas manger ses premières lettres
          fadeMs: p.word ? Math.min(o.fadeMs, 8) : o.fadeMs,
          title: p.title,
          album: m ? `${pad(m.n)} ${m.en}` : undefined,
          track: p.word ?? (p.v.ayah || undefined),
          gainDb,
          // Un mot est déjà coupé au plus près : pas de resserrement
          trimDb: p.word ? undefined : trimDb,
        });
        if (p.word) wordFiles++;
        else files.push({ file: p.out, surah: p.v.surah, ayah: p.v.ayah, withBasmala: !!p.v.withBasmala });
        done++;
        progress(done / pieces.length, `Export ${done}/${pieces.length}`, { count: [done, pieces.length] });
      }
    };
    await Promise.all([work(), work(), work()]);
    files.sort((a, b) => a.surah - b.surah || a.ayah - b.ayah);
  }
  const timingFiles = o.timings.map((format) => writeTimings(format, dir, req.path, verses, o.audio && o.unit !== 'word' ? names : null, meta));
  return { files, timingFiles, dir, wordFiles, bases };
}

const LF = String.fromCharCode(10);
const CRLF = String.fromCharCode(13, 10);
const TAB = String.fromCharCode(9);

const clock = (t: number, sep = '.') => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0').replace('.', sep)}`;
};

/** Écrit les minutages (temps du fichier d'origine) dans le format demandé */
function writeTimings(format: TimingFormat, dir: string, source: string, verses: Exported[], names: Map<Exported, string> | null, meta: SurahMeta[]): string {
  const base = path.join(dir, `${safe(path.parse(source).name)}.versets`);
  const label = (v: Exported) => (v.ayah === 0 ? `${v.surah}:basmala` : `${v.surah}:${v.ayah}${v.withBasmala ? ' (avec basmala)' : ''}`);
  let file: string;
  let text: string;
  switch (format) {
    case 'json':
      file = `${base}.json`;
      text = JSON.stringify(
        {
          source: path.basename(source),
          verses: verses.map((v) => ({
            surah: v.surah,
            surahName: meta[v.surah - 1]?.en,
            ayah: v.ayah,
            withBasmala: v.withBasmala || undefined,
            start: v.start,
            end: v.end,
            file: names?.get(v),
            words: v.words?.map((w) => ({ text: w.w, start: w.start, end: w.end })),
          })),
        },
        null,
        2,
      );
      break;
    case 'csv':
      file = `${base}.csv`;
      text =
        ['sourate;verset;debut;fin;duree;fichier', ...verses.map((v) => [v.surah, v.ayah, v.start.toFixed(3), v.end.toFixed(3), (v.end - v.start).toFixed(3), names?.get(v) ?? ''].join(';'))].join(CRLF) +
        CRLF;
      break;
    case 'lrc':
      // LRC « enrichi » : un horodatage par mot quand le minutage des mots est connu
      file = `${base}.lrc`;
      text =
        [
          `[ti:${path.parse(source).name}]`,
          ...verses.map((v) => {
            const words = v.words?.length ? v.words.map((w) => `<${clock(w.start)}>${w.w}`).join(' ') : '';
            return `[${clock(v.start)}]${words || label(v)}`;
          }),
        ].join(LF) + LF;
      break;
    case 'audacity':
      // Étiquettes Audacity : Fichier › Importer › Étiquettes
      file = `${base}.audacity.txt`;
      text = verses.map((v) => [v.start.toFixed(6), v.end.toFixed(6), label(v)].join(TAB)).join(LF) + LF;
      break;
  }
  fs.writeFileSync(file, text, 'utf8');
  return file;
}
