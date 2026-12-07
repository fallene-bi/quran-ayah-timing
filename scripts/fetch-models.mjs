// Récupère les modèles d'IA dans models/ (embarqués dans l'installateur par electron-builder) :
// copiés depuis le cache de l'application s'ils y sont déjà, sinon téléchargés depuis Hugging Face.
// node scripts/fetch-models.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'models');
const appCache = path.join(process.env.APPDATA ?? path.join(os.homedir(), '.config'), 'quran-verse-splitter', 'models');

/** Modèles fournis : identifiant, fichiers ONNX attendus, chargement (pour le téléchargement) */
const MODELS = [
  { id: 'Mustanad/whisper-base-ar-quran-onnx', onnx: ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'], load: (T) => T.pipeline('automatic-speech-recognition', 'Mustanad/whisper-base-ar-quran-onnx', { dtype: 'q8', device: 'cpu' }) },
  { id: 'omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx', onnx: ['encoder_model.onnx', 'decoder_model_merged.onnx'], load: (T) => T.pipeline('automatic-speech-recognition', 'omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx', { dtype: 'fp32', device: 'cpu' }) },
  {
    id: 'mostafanewir70/quran-recitation-ctc-onnx',
    onnx: ['model_q4.onnx'],
    load: async (T) => {
      await T.AutoProcessor.from_pretrained('mostafanewir70/quran-recitation-ctc-onnx');
      await T.AutoTokenizer.from_pretrained('mostafanewir70/quran-recitation-ctc-onnx');
      await T.AutoModelForCTC.from_pretrained('mostafanewir70/quran-recitation-ctc-onnx', { dtype: 'q4', device: 'cpu' });
    },
  },
];

const complete = (dir, m) => fs.existsSync(path.join(dir, 'config.json')) && m.onnx.every((f) => fs.existsSync(path.join(dir, 'onnx', f)));
const size = (dir) => fs.readdirSync(dir, { recursive: true }).reduce((s, f) => s + (fs.statSync(path.join(dir, f)).isFile() ? fs.statSync(path.join(dir, f)).size : 0), 0);

for (const m of MODELS) {
  const target = path.join(out, ...m.id.split('/'));
  if (complete(target, m)) {
    console.log(`✓ ${m.id} (déjà là)`);
    continue;
  }
  const cached = path.join(appCache, ...m.id.split('/'));
  if (complete(cached, m)) {
    fs.cpSync(cached, target, { recursive: true });
    console.log(`✓ ${m.id} copié depuis le cache de l'application`);
  } else {
    console.log(`… ${m.id} : téléchargement`);
    const T = createRequire(import.meta.url)('@huggingface/transformers');
    T.env.cacheDir = out;
    T.env.allowLocalModels = false;
    await m.load(T);
    if (!complete(target, m)) throw new Error(`${m.id} : fichiers manquants après téléchargement`);
    console.log(`✓ ${m.id} téléchargé`);
  }
}
console.log(`Modèles dans ${out} : ${(size(out) / 1e6).toFixed(0)} Mo`);
