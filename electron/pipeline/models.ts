/**
 * Modèles d'IA embarqués : fournis avec l'application (dossier `models/` du projet, copié dans les
 * ressources de l'installateur par electron-builder), ils se chargent sans réseau. Un modèle absent du
 * dossier embarqué (développement sans `npm run fetch:models`) est téléchargé dans le cache, comme avant.
 */
import fs from 'node:fs';
import path from 'node:path';

type Transformers = typeof import('@huggingface/transformers', { with: { 'resolution-mode': 'require' } });

/** Dossier des modèles embarqués ; par défaut `models/` à la racine du projet (outils en ligne de commande, tests) */
let modelsDir = path.join(__dirname, '..', '..', '..', 'models');

export function setModelsDir(dir: string) {
  modelsDir = dir;
}

export function bundledModelsDir(): string {
  return modelsDir;
}

/** Le modèle `id` (« organisation/nom ») est-il fourni avec l'application ? */
export function isBundled(id: string): boolean {
  return fs.existsSync(path.join(modelsDir, ...id.split('/'), 'config.json'));
}

/**
 * Prépare transformers.js pour charger `id` : depuis le dossier embarqué s'il y est (aucun accès réseau),
 * sinon depuis Hugging Face avec mise en cache dans `cacheDir`.
 * À appeler juste avant chaque chargement : les réglages de transformers.js sont globaux.
 */
export function useModel(T: Transformers, id: string, cacheDir: string) {
  T.env.cacheDir = cacheDir;
  if (isBundled(id)) {
    T.env.localModelPath = modelsDir + path.sep;
    T.env.allowLocalModels = true;
    T.env.allowRemoteModels = false;
  } else {
    T.env.allowLocalModels = false;
    T.env.allowRemoteModels = true;
  }
}
