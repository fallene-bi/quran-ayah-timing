/**
 * Télécharge les textes Warsh et Qalûn (Complexe du roi Fahd, via fawazahmed0/quran-api, numérotation
 * des versets ramenée à celle de Hafs) et écrit electron/resources/quran-<lecture>.json :
 * { basmala: texte, surahs: [[texte du verset 1, texte du verset 2, …], …] }
 * Usage : node scripts/fetch-riwayat.mjs (à lancer une fois ; les fichiers sont versionnés)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDITIONS = { warsh: 'ara-quranwarsh', qaloon: 'ara-quranqaloon' };

for (const [riwaya, edition] of Object.entries(EDITIONS)) {
  const res = await fetch(`https://cdn.jsdelivr.net/gh/fawazahmed0/quran-api@1/editions/${edition}.min.json`);
  if (!res.ok) throw new Error(`${edition}: HTTP ${res.status}`);
  const verses = (await res.json()).quran;
  // Marque de sens droite-à-gauche (U+200F) présente en fin de verset dans certaines éditions
  const clean = (t) => t.replace(/[‏﻿]/g, '').trim();
  const surahs = [];
  for (const v of verses) (surahs[v.chapter - 1] ??= [])[v.verse - 1] = clean(v.text);
  if (surahs.length !== 114 || verses.length !== 6236) throw new Error(`${edition}: ${surahs.length} sourates, ${verses.length} versets`);
  const out = path.join(root, 'electron', 'resources', `quran-${riwaya}.json`);
  fs.writeFileSync(out, JSON.stringify({ basmala: surahs[0][0], surahs }));
  console.log(`${riwaya} : ${verses.length} versets -> ${out}`);
}
