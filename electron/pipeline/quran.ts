/**
 * Texte du Coran (resources/quran.json) sous forme d'une suite continue de mots normalisés :
 * basmala (verset 0) devant chaque sourate sauf 1 et 9, puis les versets. L'alignement parcourt
 * cette suite, ce qui permet à un fichier de passer d'une sourate à la suivante sans réglage.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { SurahMeta } from '../../shared/types';

interface RawQuran {
  basmala: { t: string; c: string };
  surahs: { n: number; name: string; en: string; ayahs: { t: string; c: string }[] }[];
}

export interface QWord {
  surah: number;
  ayah: number;
  /** Rang du mot dans le verset */
  index: number;
  w: string;
}

export interface QuranText {
  words: QWord[];
  /** Premier mot de chaque verset : clé `${sourate}:${verset}` */
  verseStart: Map<string, number>;
  verseLength: Map<string, number>;
  meta: SurahMeta[];
  display(surah: number, ayah: number): string;
  /** Mots voyellés du verset, dans le même ordre que les mots normalisés (signes de pause écartés) */
  displayWords(surah: number, ayah: number): string[];
}

const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

/** Texte arabe ramené à ses lettres de base, pour comparer le texte entendu et le texte écrit */
export function normalizeArabic(text: string): string {
  return text
    .replace(/\uFEFF/g, '')
    .replace(TASHKEEL, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')
    .replace(/[^\u0621-\u064A\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitWords(text: string): string[] {
  const n = normalizeArabic(text);
  return n ? n.split(' ') : [];
}

let cached: QuranText | null = null;

export function loadQuran(resourcesDir: string): QuranText {
  if (cached) return cached;
  const raw = JSON.parse(fs.readFileSync(path.join(resourcesDir, 'quran.json'), 'utf8')) as RawQuran;
  const words: QWord[] = [];
  const verseStart = new Map<string, number>();
  const verseLength = new Map<string, number>();
  const push = (surah: number, ayah: number, text: string) => {
    verseStart.set(`${surah}:${ayah}`, words.length);
    const list = splitWords(text);
    verseLength.set(`${surah}:${ayah}`, list.length);
    list.forEach((w, index) => words.push({ surah, ayah, index, w }));
  };
  for (const s of raw.surahs) {
    if (s.n !== 1 && s.n !== 9) push(s.n, 0, raw.basmala.c);
    s.ayahs.forEach((a, i) => push(s.n, i + 1, a.c));
  }
  cached = {
    words,
    verseStart,
    verseLength,
    meta: raw.surahs.map((s) => ({ n: s.n, name: s.name, en: s.en, ayahs: s.ayahs.length })),
    display: (surah, ayah) => (ayah === 0 ? raw.basmala.t : raw.surahs[surah - 1]?.ayahs[ayah - 1]?.t ?? ''),
    displayWords: (surah, ayah) =>
      (ayah === 0 ? raw.basmala.t : raw.surahs[surah - 1]?.ayahs[ayah - 1]?.t ?? '')
        .trim()
        .split(/\s+/)
        .filter((w) => /[\u0621-\u064A]/.test(w)),
  };
  return cached;
}
