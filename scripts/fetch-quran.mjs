/**
 * Télécharge le texte du Coran (api.alquran.cloud) et écrit electron/resources/quran.json :
 * { basmala: { t, c }, surahs: [{ n, name, en, ayahs: [{ t: texte affiché (simple), c: texte nu (simple-clean) }] }] }
 * La basmala collée au verset 1 par la source (sourates 2 à 114 sauf 9) en est retirée : elle est
 * traitée à part (« verset 0 »), comme dans les fichiers verset par verset (EveryAyah).
 * Usage : npm run fetch:quran (à lancer une fois ; le fichier est versionné)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const get = async (edition) => {
  const res = await fetch(`https://api.alquran.cloud/v1/quran/${edition}`);
  if (!res.ok) throw new Error(`${edition}: HTTP ${res.status}`);
  return (await res.json()).data.surahs;
};
const [simple, clean] = await Promise.all([get('quran-simple'), get('quran-simple-clean')]);
const bom = (text) => text.replace(/^﻿/, '');
const dropWords = (text, n) => text.split(' ').slice(n).join(' ');
const basmala = { t: bom(simple[0].ayahs[0].text), c: bom(clean[0].ayahs[0].text) };
const surahs = simple.map((s, i) => ({
  n: s.number,
  name: s.name.replace(/^سُورَةُ\s*/, ''),
  en: s.englishName,
  ayahs: s.ayahs.map((a, j) => {
    let t = bom(a.text);
    let c = bom(clean[i].ayahs[j].text);
    if (j === 0 && s.number !== 1 && s.number !== 9) {
      if (!c.startsWith(basmala.c + ' ')) throw new Error(`basmala absente : sourate ${s.number}`);
      t = dropWords(t, 4);
      c = dropWords(c, 4);
    }
    return { t, c };
  }),
}));
const out = path.join(root, 'electron', 'resources', 'quran.json');
fs.writeFileSync(out, JSON.stringify({ basmala, surahs }));
console.log(`${surahs.length} sourates, ${surahs.reduce((n, s) => n + s.ayahs.length, 0)} versets -> ${out}`);
