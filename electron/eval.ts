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
  { model: model as 'base' | 'tiny', surah: 0, startAyah: 1, minPause: +(process.env['MIN_PAUSE'] ?? 0.3), ctc: process.env['CTC'] !== '0', words: false, riwaya: (process.env['RIWAYA'] as 'hafs') ?? 'hafs' },
  {
    resourcesDir: path.join(__dirname, '..', '..', 'electron', 'resources'),
    cacheDir: process.env['MODELS_DIR'] ?? path.join(os.homedir(), '.quran-verse-splitter', 'models'),
    signal: new AbortController().signal,
    progress: () => undefined,
  },
).then((r) => {
  const errors: number[] = [];
  const lines: string[] = [];
  const byMethod = new Map<string, { now: number[]; before: number[]; check: number }>();
  for (const [ayah, start] of ref) {
    if (ayah === 1) continue; // début du verset 1 : basmala comprise ou non selon la référence
    const v = r.verses.find((x) => x.ayah === ayah);
    if (!v) {
      lines.push(`  ${ayah} : absent`);
      continue;
    }
    const e = v.start - start;
    errors.push(Math.abs(e));
    const m = v.method ?? '?';
    const st = byMethod.get(m) ?? byMethod.set(m, { now: [], before: [], check: 0 }).get(m)!;
    st.now.push(Math.abs(e));
    const est = (v as unknown as Record<string, number>)['estimated'];
    if (est !== undefined) st.before.push(Math.abs(est - start));
    if (v.check) st.check++;
    if (Math.abs(e) > 0.5) lines.push(`  ${ayah} [${m}${v.check ? ', à vérifier' : ''}] : ${e > 0 ? '+' : ''}${e.toFixed(2)} s${est !== undefined ? ` (avant CTC ${(est - start).toFixed(2)})` : ''}`);
  }
  const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1].toFixed(2) : '-');
  const within = (a: number[], lim: number) => (a.length ? Math.round((a.filter((x) => x <= lim).length / a.length) * 100) : 0);
  byMethod.forEach((st, m) =>
    lines.unshift(`  ${m} : ${st.now.length} frontières, médiane ${med(st.now)} s, ≤0,3 s ${within(st.now, 0.3)} %, ≤0,5 s ${within(st.now, 0.5)} %, à vérifier ${st.check}` +
      (st.before.length ? ` | sans CTC : médiane ${med(st.before)} s, ≤0,3 s ${within(st.before, 0.3)} %, ≤0,5 s ${within(st.before, 0.5)} %` : '')),
  );
  errors.sort((a, b) => a - b);
  const pct = (lim: number) => Math.round((errors.filter((e) => e <= lim).length / Math.max(1, ref.length - 1)) * 100);
  console.log(`${path.basename(file)} [${model}] durée ${r.duration.toFixed(0)} s, ${r.chunks.length} morceaux, analyse ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  console.log(`  versets ${r.verses.length}, frontières ≤0,3 s : ${pct(0.3)} %, ≤0,5 s : ${pct(0.5)} %, ≤1 s : ${pct(1)} %, médiane ${(errors[errors.length >> 1] ?? 0).toFixed(2)} s`);
  lines.forEach((l) => console.log(l));
});
