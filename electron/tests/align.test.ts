/**
 * Tests de l'alignement sur des récitations synthétiques : le « texte entendu » de chaque morceau est
 * le texte exact du Coran, chaque mot dure 0,45 s, les pauses sont nettes. Aucun modèle ni fichier audio.
 * npm run test:pipeline
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { FRAME, loudnessGain, silenceThreshold, type Region } from '../pipeline/audio';
import { alignAll, type Transcribed } from '../pipeline/align';
import { loadQuran, type QuranText } from '../pipeline/quran';
import { applyBasmala, fileName } from '../exporter';
import type { VerseSegment } from '../../shared/types';

const resources = path.join(__dirname, '..', '..', '..', 'electron', 'resources');
const hafs = loadQuran(resources, 'hafs');

/** Mots normalisés d'un verset (ou d'une partie : mots [from, to[) */
function say(q: QuranText, surah: number, ayah: number, from = 0, to?: number): string[] {
  const first = q.verseStart.get(`${surah}:${ayah}`)!;
  const n = q.verseLength.get(`${surah}:${ayah}`)!;
  return q.words.slice(first, first + n).map((w) => w.w).slice(from, to);
}

const WORD = 0.45;
const INNER_PAUSE = 0.5;
const PAUSE = 1.2;

/**
 * Construit une récitation : chaque morceau est une liste de passages séparés par une courte pause
 * intérieure ; les morceaux sont séparés par une pause plus longue. Rend aussi les zones de parole.
 */
function recite(chunks: string[][][]) {
  let t = 1;
  const items: Transcribed[] = [];
  const zones: Region[][] = [];
  for (const parts of chunks) {
    const regions: Region[] = [];
    parts.forEach((words, k) => {
      if (k) t += INNER_PAUSE;
      const start = t;
      t += words.length * WORD;
      regions.push({ start, end: t });
    });
    items.push({ chunk: { start: regions[0].start, end: t, regions }, text: parts.flat().join(' ') });
    zones.push(regions);
    t += PAUSE;
  }
  const duration = t + 1;
  const db = new Float32Array(Math.ceil(duration / FRAME)).fill(-70);
  for (const r of zones.flat()) for (let f = Math.floor(r.start / FRAME); f < Math.ceil(r.end / FRAME); f++) db[f] = -20;
  return { items, zones, db, duration };
}

const run = (q: QuranText, r: ReturnType<typeof recite>, surah = 0, startAyah = 1) => alignAll(r.items, q, r.db, { surah, startAyah, duration: r.duration }).verses;
const keys = (vs: VerseSegment[]) => vs.map((v) => `${v.surah}:${v.ayah}`);
const range = (s: number, a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => `${s}:${a + k}`);

describe('alignement', () => {
  it('trouve la sourate seul et coupe chaque verset dans la pause qui le précède (Al-Ikhlas)', () => {
    const r = recite([1, 2, 3, 4].map((a) => [say(hafs, 112, a)]));
    const vs = run(hafs, r);
    assert.deepEqual(keys(vs), range(112, 1, 4));
    vs.forEach((v, k) => {
      const chunk = r.items[k].chunk;
      const prevEnd = k ? r.items[k - 1].chunk.end : 0;
      assert.ok(v.start >= prevEnd - 0.01 && v.start <= chunk.start + 0.01, `début de ${v.ayah} (${v.start}) hors de la pause [${prevEnd}, ${chunk.start}]`);
      assert.ok(v.end >= chunk.end - 0.01, `fin de ${v.ayah} (${v.end}) avant la fin de sa voix (${chunk.end})`);
    });
  });

  it('suit une sourate entière, verset par verset (Al-Buruj, 22 versets)', () => {
    const r = recite(range(85, 1, 22).map((k) => [say(hafs, 85, +k.split(':')[1])]));
    const vs = run(hafs, r);
    assert.deepEqual(keys(vs), range(85, 1, 22));
    for (let k = 1; k < vs.length; k++) assert.ok(vs[k].start >= vs[k - 1].end - 0.001, `chevauchement ${k}`);
  });

  it('coupe deux versets d\'un même morceau sur la pause intérieure', () => {
    const r = recite([[say(hafs, 112, 1)], [say(hafs, 112, 2), say(hafs, 112, 3)], [say(hafs, 112, 4)]]);
    const vs = run(hafs, r);
    assert.deepEqual(keys(vs), range(112, 1, 4));
    const [a, b] = r.zones[1];
    assert.ok(vs[2].start >= a.end - 0.05 && vs[2].start <= b.start + 0.05, `coupure 112:3 à ${vs[2].start}, pause [${a.end}, ${b.start}]`);
  });

  it('ignore l\'isti\'adha récitée avant le premier verset', () => {
    const r = recite([[['اعوذ', 'بالله', 'من', 'الشيطان', 'الرجيم']], ...[1, 2, 3, 4].map((a) => [say(hafs, 112, a)])]);
    const vs = run(hafs, r);
    assert.deepEqual(keys(vs), range(112, 1, 4));
    assert.ok(vs[0].start >= r.items[0].chunk.end - 0.01, 'le verset 1 commence après l\'isti\'adha');
  });

  it('place la coupure sur la reprise quand le récitateur recommence un verset', () => {
    // 85:4 commencé, interrompu, puis repris depuis son début
    const r = recite([[say(hafs, 85, 1)], [say(hafs, 85, 2)], [say(hafs, 85, 3)], [say(hafs, 85, 4, 0, 2)], [say(hafs, 85, 4)], [say(hafs, 85, 5)]]);
    const vs = run(hafs, r, 85, 1);
    assert.deepEqual(keys(vs), range(85, 1, 5));
    const restart = r.items[4].chunk.start;
    assert.ok(vs[3].start > r.items[3].chunk.end && vs[3].start <= restart + 0.01, `85:4 commence à ${vs[3].start}, reprise à ${restart}`);
    assert.ok(vs[2].end <= r.items[3].chunk.start + 0.01, `85:3 déborde sur le début interrompu (${vs[2].end})`);
  });

  it('n\'allonge pas le dernier verset quand la fin est répétée', () => {
    const r = recite([...[1, 2, 3, 4].map((a) => [say(hafs, 112, a)]), [say(hafs, 112, 4)]]);
    const vs = run(hafs, r);
    assert.deepEqual(keys(vs), range(112, 1, 4));
    assert.ok(vs[3].end <= r.items[4].chunk.start + 0.01, `112:4 finit à ${vs[3].end}, répétition à ${r.items[4].chunk.start}`);
  });

  it('aligne sur Warsh et Qalûn dans le même processus qu\'une analyse en Hafs', () => {
    // Régression : l'index de recherche était gardé pour le premier texte chargé
    assert.equal(run(hafs, recite(range(85, 1, 22).map((k) => [say(hafs, 85, +k.split(':')[1])]))).length, 22);
    for (const riwaya of ['warsh', 'qaloon'] as const) {
      const q = loadQuran(resources, riwaya);
      const vs = run(q, recite(range(85, 1, 22).map((k) => [say(q, 85, +k.split(':')[1])])));
      assert.deepEqual(keys(vs), range(85, 1, 22), riwaya);
    }
  });
});

describe('export', () => {
  const meta = hafs.meta;
  const v = (ayah: number, start: number, end: number): VerseSegment => ({ surah: 85, ayah, start, end, confidence: 1, heard: '' });

  it('nomme les fichiers selon le modèle', () => {
    assert.equal(fileName('{sss}{aaa}', v(3, 0, 1), meta[84], 'C:/a/Buruj.mp3'), '085003');
    assert.equal(fileName('{s}-{a} {file}', v(3, 0, 1), meta[84], 'C:/a/Buruj.mp3'), '85-3 Buruj');
    assert.equal(fileName('{a}?:*', v(3, 0, 1), meta[84], 'x.mp3'), '3___');
  });

  it('traite la basmala : à part, collée au verset 1 ou retirée', () => {
    const vs = [v(0, 0, 2), v(1, 2, 5), v(2, 5, 8)];
    assert.equal(applyBasmala(vs, 'separate').length, 3);
    const joined = applyBasmala(vs, 'withFirst');
    assert.deepEqual(joined.map((x) => [x.ayah, x.start, !!x.withBasmala]), [[1, 0, true], [2, 5, false]]);
    assert.deepEqual(applyBasmala(vs, 'drop').map((x) => x.ayah), [1, 2]);
  });

  it('calcule un gain qui vise -16 LUFS sans dépasser -1 dBTP', () => {
    assert.equal(loudnessGain({ i: -20, tp: -10 }), 4);
    assert.equal(loudnessGain({ i: -20, tp: -3 }), 2);
    assert.equal(loudnessGain({ i: -10, tp: 0 }), -6);
    assert.equal(loudnessGain({ i: -60, tp: -40 }), 20);
    assert.equal(silenceThreshold({ i: -16, tp: -1 }), -41);
    assert.equal(silenceThreshold({ i: -50, tp: -20 }), -60);
  });
});
