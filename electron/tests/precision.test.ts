/**
 * Précision sur de vraies récitations, comparée aux minutages de mp3quran.net (fixtures/*.json :
 * [verset, début, fin]). Les enregistrements ne sont pas fournis : placez-les dans electron/tests/audio
 * (ou QVS_AUDIO_DIR), sinon ces tests sont sautés. Première exécution : quelques minutes par fichier
 * (transcription) ; ensuite quelques secondes (cache de l'application).
 * npm run test:pipeline
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { analyzeFile } from '../pipeline/analyze';

const root = path.join(__dirname, '..', '..', '..', 'electron');
const audioDir = process.env['QVS_AUDIO_DIR'] ?? path.join(root, 'tests', 'audio');
const cacheDir =
  process.env['MODELS_DIR'] ?? (process.env['APPDATA'] ? path.join(process.env['APPDATA'], 'quran-verse-splitter', 'models') : path.join(os.homedir(), '.quran-verse-splitter', 'models'));

interface Case {
  name: string;
  file: string;
  surah: number;
  /** Écart médian maximal des débuts de verset (s) */
  median: number;
  /** Part minimale des débuts à moins de 0,5 s de la référence */
  within: number;
}

const CASES: Case[] = [
  { name: 'Ash-Shuraim — Al-Mulk', file: 'shuraim-067', surah: 67, median: 0.2, within: 0.9 },
  { name: 'Al-Minshawi — Al-A\'la', file: 'minshawi-087', surah: 87, median: 0.2, within: 0.9 },
  // La référence coupe à la fin du verset précédent, l'application 0,35 s avant la voix : écart attendu ~0,8 s
  { name: 'Al-Muaiqly — An-Naba\'', file: 'muaiqly-078', surah: 78, median: 1.0, within: 0 },
];

describe('précision sur de vraies récitations', () => {
  for (const c of CASES) {
    const audio = path.join(audioDir, `${c.file}.mp3`);
    it(c.name, { skip: !fs.existsSync(audio) && 'enregistrement absent', timeout: 30 * 60 * 1000 }, async () => {
      const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', `${c.file}.json`), 'utf8')) as [number, number, number][];
      const r = await analyzeFile(
        audio,
        { model: 'base', surah: 0, startAyah: 1, minPause: 0.3, ctc: true, words: false, riwaya: 'hafs' },
        { resourcesDir: path.join(root, 'resources'), cacheDir, signal: new AbortController().signal, progress: () => undefined },
      );
      const expected = ref.filter(([a]) => a > 0).map(([a]) => a);
      const found = r.verses.filter((v) => v.surah === c.surah && v.ayah > 0).map((v) => v.ayah);
      assert.deepEqual(found, expected, 'versets trouvés');
      // Début du verset 1 exclu : basmala comprise ou non selon la référence
      const errors = ref
        .filter(([a]) => a > 1)
        .map(([a, start]) => Math.abs(r.verses.find((v) => v.surah === c.surah && v.ayah === a)!.start - start))
        .sort((x, y) => x - y);
      const median = errors[errors.length >> 1];
      const within = errors.filter((e) => e <= 0.5).length / errors.length;
      console.log(`  ${c.name} : ${found.length} versets, écart médian ${median.toFixed(2)} s, ≤ 0,5 s ${Math.round(within * 100)} %${r.cached ? ' (transcription en cache)' : ''}`);
      assert.ok(median <= c.median, `écart médian ${median.toFixed(2)} s > ${c.median} s`);
      assert.ok(within >= c.within, `${Math.round(within * 100)} % des débuts à moins de 0,5 s (minimum ${c.within * 100} %)`);
    });
  }
});
