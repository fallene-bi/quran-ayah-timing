/**
 * Outil de développement : analyse un fichier sans l'interface.
 * node dist-electron/electron/cli.js <fichier> [base|tiny] [sourate] [verset]
 */
import os from 'node:os';
import path from 'node:path';
import { analyzeFile } from './pipeline/analyze';

const [file, model = 'base', surah = '0', ayah = '1'] = process.argv.slice(2);
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
analyzeFile(
  file,
  { model: model as 'base' | 'tiny', surah: +surah, startAyah: +ayah, minPause: +(process.env['MIN_PAUSE'] ?? 0.3), ctc: process.env['CTC'] !== '0', words: false, riwaya: (process.env['RIWAYA'] as 'hafs') ?? 'hafs' },
  {
    resourcesDir: path.join(__dirname, '..', '..', 'electron', 'resources'),
    cacheDir: process.env['MODELS_DIR'] ?? path.join(os.homedir(), '.quran-verse-splitter', 'models'),
    signal: new AbortController().signal,
    progress: (stage, f, msg) => process.stderr.write(`\r${stage} ${Math.round(f * 100)}% ${msg ?? ''}`.padEnd(70)),
  },
).then((r) => {
  process.stderr.write('\n');
  for (const c of r.chunks) console.log(`  [${fmt(c.start)}-${fmt(c.end)}] ${c.from ? `${c.from.join(':')}→${c.to!.join(':')}` : 'hors Coran'} (${c.cost}) ${c.text}`);
  for (const v of r.verses) console.log(`${v.surah}:${v.ayah}\t${fmt(v.start)} → ${fmt(v.end)}\t${Math.round(v.confidence * 100)}%`);
});
