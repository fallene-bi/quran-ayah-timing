/** Export des versets d'un fichier en fichiers séparés (ffmpeg, 3 en parallèle) */
import fs from 'node:fs';
import path from 'node:path';
import type { ExportRequest, ExportResult, SurahMeta, VerseSegment } from '../shared/types';
import { cutSegment } from './pipeline/audio';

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

/** Applique le choix pour la basmala : fichier à part (verset 0), collée au verset 1, ou retirée */
export function applyBasmala(verses: VerseSegment[], mode: ExportRequest['options']['basmala']): VerseSegment[] {
  if (mode === 'separate') return verses;
  const out: VerseSegment[] = [];
  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    if (v.ayah !== 0) {
      out.push(v);
      continue;
    }
    const next = verses[i + 1];
    if (mode === 'withFirst' && next && next.surah === v.surah && next.ayah === 1) {
      out.push({ ...next, start: v.start });
      i++;
    }
  }
  return out;
}

export async function exportVerses(
  req: ExportRequest,
  meta: SurahMeta[],
  progress: (fraction: number, message: string) => void,
): Promise<ExportResult> {
  const o = req.options;
  const dir = o.subfolder ? path.join(o.outDir, safe(path.parse(req.path).name)) : o.outDir;
  fs.mkdirSync(dir, { recursive: true });
  const verses = applyBasmala(req.verses, o.basmala).filter((v) => v.end - v.start > 0.05);
  const files: string[] = [];
  let done = 0;
  let index = 0;
  const work = async () => {
    while (index < verses.length) {
      const v = verses[index++];
      const m = meta[v.surah - 1];
      const out = path.join(dir, `${fileName(o.pattern, v, m, req.path)}.${o.format}`);
      await cutSegment(req.path, out, v.start, v.end, {
        format: o.format,
        bitrate: o.bitrate,
        fadeMs: o.fadeMs,
        title: v.ayah === 0 ? `${m?.en ?? v.surah} — Basmala` : `${m?.en ?? v.surah} ${v.surah}:${v.ayah}`,
        album: m ? `${pad(m.n)} ${m.en}` : undefined,
        track: v.ayah || undefined,
      });
      files.push(out);
      done++;
      progress(done / verses.length, `Export ${done}/${verses.length}`);
    }
  };
  await Promise.all([work(), work(), work()]);
  return { files: files.sort(), dir };
}
