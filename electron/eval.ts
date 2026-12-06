/**
 * Outil de développement : compare les coupures trouvées à un minutage de référence (mp3quran).
 * node dist-electron/electron/eval.js <audio> <reference.json [[verset, début, fin], …]> [base|tiny]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeFile } from './pipeline/analyze';

const [file, refFile, model = 'base'] = process.argv.slice(2);
const ref = JSON.parse(fs.readFileSync(refFile, 'utf8')) as [number, number, number][];
const t0 = Date.now();
analyzeFile(
  file,
  { model: model as 'base' | 'tiny', surah: 0, startAyah: 1, minPause: 0.3 },
  {
    resourcesDir: path.join(__dirname, '..', '..', 'electron', 'resources'),
    cacheDir: process.env['MODELS_DIR'] ?? path.join(os.homedir(), '.quran-verse-splitter', 'models'),
    signal: new AbortController().signal,
    progress: () => undefined,
  },
).then((r) => {
  const errors: number[] = [];
  const lines: string[] = [];
  for (const [ayah, start] of ref) {
    if (ayah === 1) continue; // début du verset 1 : basmala comprise ou non selon la référence
    const v = r.verses.find((x) => x.ayah === ayah);
    if (!v) {
      lines.push(`  ${ayah} : absent`);
      continue;
    }
    const e = v.start - start;
    errors.push(Math.abs(e));
    if (Math.abs(e) > 0.5) lines.push(`  ${ayah} : ${e > 0 ? '+' : ''}${e.toFixed(2)} s (réf ${start.toFixed(2)})`);
  }
  errors.sort((a, b) => a - b);
  const pct = (lim: number) => Math.round((errors.filter((e) => e <= lim).length / Math.max(1, ref.length - 1)) * 100);
  console.log(`${path.basename(file)} [${model}] durée ${r.duration.toFixed(0)} s, ${r.chunks.length} morceaux, analyse ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`  versets ${r.verses.length}, frontières ≤0,3 s : ${pct(0.3)} %, ≤0,5 s : ${pct(0.5)} %, ≤1 s : ${pct(1)} %, médiane ${(errors[errors.length >> 1] ?? 0).toFixed(2)} s`);
  lines.forEach((l) => console.log(l));
});
