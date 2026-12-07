/**
 * Reconnaissance de la récitation : modèles Whisper affinés sur le Coran par Tarteel
 * (tarteel-ai/whisper-*-ar-quran, licence Apache 2.0), version ONNX, exécutés sur le processeur
 * par transformers.js + onnxruntime-node. Poids téléchargés depuis Hugging Face au premier usage,
 * puis gardés dans le dossier de l'application (hors ligne ensuite).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AsrModel } from '../../shared/types';
import { isBundled, useModel } from './models';

export const MODELS: Record<AsrModel, { id: string; dtype: string; multilingual: boolean }> = {
  // Plus précis ; seule version ONNX publiée : quantifiée 8 bits (~100 Mo)
  base: { id: 'Mustanad/whisper-base-ar-quran-onnx', dtype: 'q8', multilingual: false },
  // Plus léger en calcul ; entend aussi l'isti'adha (~150 Mo en fp32)
  tiny: { id: 'omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx', dtype: 'fp32', multilingual: true },
};

type Transcriber = (audio: Float32Array, options?: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;

const loaded = new Map<string, Promise<Transcriber>>();

export function isDownloaded(model: AsrModel, cacheDir: string): boolean {
  return isBundled(MODELS[model].id) || fs.existsSync(path.join(cacheDir, ...MODELS[model].id.split('/'), 'onnx'));
}

export function loadAsr(model: AsrModel, cacheDir: string, progress?: (fraction: number) => void): Promise<Transcriber> {
  let loading = loaded.get(model);
  if (!loading) {
    loading = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const T = require('@huggingface/transformers') as typeof import('@huggingface/transformers', { with: { 'resolution-mode': 'require' } });
      useModel(T, MODELS[model].id, cacheDir);
      const files = new Map<string, { loaded: number; total: number }>();
      const asr = await T.pipeline('automatic-speech-recognition', MODELS[model].id, {
        dtype: MODELS[model].dtype as never,
        device: 'cpu',
        progress_callback: (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status === 'progress' && p.file && p.total) {
            files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
            let a = 0;
            let b = 0;
            files.forEach((f) => ((a += f.loaded), (b += f.total)));
            progress?.(b ? a / b : 0);
          }
        },
      });
      return asr as unknown as Transcriber;
    })();
    loaded.set(model, loading);
    loading.catch(() => loaded.delete(model));
  }
  return loading;
}

export async function transcribe(asr: Transcriber, model: AsrModel, audio: Float32Array): Promise<string> {
  const options = MODELS[model].multilingual ? { language: 'arabic', task: 'transcribe' } : {};
  const out = await asr(audio, options);
  return ((Array.isArray(out) ? out[0]?.text : out.text) ?? '').trim();
}
