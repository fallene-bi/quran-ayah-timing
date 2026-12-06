# Découpeur de versets

Application de bureau (Ionic Angular + Electron) qui découpe des récitations du Coran **verset par verset**, pour n'importe quelle sourate, avec plusieurs fichiers à la fois. La reconnaissance utilise les modèles Whisper affinés sur le Coran par **Tarteel** (`tarteel-ai/whisper-*-ar-quran`, licence Apache 2.0), exécutés sur le processeur, hors ligne après le premier téléchargement (~100 Mo).

## Commandes

| Commande | Rôle |
|---|---|
| `npm install` | Dépendances (Electron, ffmpeg, transformers.js) |
| `npm run electron:dev` | Développement : `ng serve` + Electron avec rechargement |
| `npm run electron` | Compile puis lance l'application |
| `npm run dist` | Installateur Windows dans `release/` |
| `npm run analyze -- <fichier> [base\|tiny] [sourate] [verset]` | Analyse en ligne de commande (sans interface) |
| `npm run fetch:quran` | Retélécharge le texte du Coran (`electron/resources/quran.json`, déjà fourni) |

## Fonctionnement

1. **Décodage** du fichier par ffmpeg (16 kHz mono).
2. **Pauses** : énergie du signal, seuil adapté au fichier (bruit de fond / voix).
3. **Morceaux** de ≤ 24 s coupés uniquement sur les pauses, transcrits par Tarteel.
4. **Alignement** du texte entendu sur les 6236 versets (distance d'édition par mots, tolérante aux erreurs) : la sourate et le verset de départ sont trouvés automatiquement ; un fichier peut contenir plusieurs sourates, commencer en cours de sourate, contenir l'isti'adha ou des répétitions.
5. **Coupures** : dans la pause entre deux versets (0,35 s avant la reprise de la voix, au plus la moitié du silence).
6. **Alignement fin (CTC)** quand deux versets s'enchaînent sans pause nette : un second modèle (wav2vec2 affiné sur le Coran, `mostafanewir70/quran-recitation-ctc-onnx`, Apache 2.0, ~240 Mo) place chaque lettre dans le temps, à partir du texte connu du morceau ; la coupure est posée entre la dernière lettre du verset et la première du suivant. Si cet alignement est peu sûr, le verset est marqué « à vérifier » dans l'interface.
7. **Export** par ffmpeg (MP3, M4A, OGG, WAV), nom `001001.mp3` (EveryAyah) ou autre modèle, basmala à part (`…000`), collée au verset 1 ou retirée.

Dans l'interface : forme d'onde (frontières déplaçables à la souris, zoom à la molette), écoute de chaque verset, ajustement ±0,1 s, raccourcis `Espace`, `↑`/`↓`, `[`/`]`.

## Précision mesurée

Comparaison avec les minutages de mp3quran.net (modèle base) :

| Récitation | Versets trouvés | Écart médian |
|---|---|---|
| Ash-Shuraim — Al-Mulk | 30/30 | 0,12 s |
| Al-Minshawi — Al-A'la | 19/19 | 0,11 s |
| Al-Muaiqly — An-Naba' | 40/40 | 0,8 s (la référence coupe à la fin du verset précédent, ici à 0,35 s avant la voix) |

Versets enchaînés sans pause (test : pause minimale forcée à 3 s) — coupures sans pause nette :

| Récitation | Sans CTC (≤ 0,3 s) | Avec CTC (≤ 0,3 s) | Écart médian avec CTC |
|---|---|---|---|
| Al-Minshawi — Al-A'la | 50 % | 100 % | 0,09 s |
| Ash-Shuraim — Al-Mulk | 61 % | 100 % | 0,05 s |

Vitesse : environ 2,5 fois plus rapide que le temps réel sans CTC ; le CTC (modèle 4 bits, ~0,85 × le temps réel) ne tourne que sur les morceaux contenant une frontière sans pause nette.

## Structure

| Chemin | Rôle |
|---|---|
| `electron/main.ts` | Fenêtre, dialogues, IPC, protocole `media://` pour l'écoute |
| `electron/preload.ts` | API `window.splitter` exposée à l'interface |
| `electron/worker.ts` | Worker d'analyse (file d'attente, modèle gardé en mémoire) |
| `electron/exporter.ts` | Export des versets, noms de fichiers, basmala |
| `electron/pipeline/audio.ts` | ffmpeg, énergie, pauses, morceaux, découpe |
| `electron/pipeline/asr.ts` | Modèles Tarteel (transformers.js + onnxruntime-node) |
| `electron/pipeline/align.ts` | Alignement texte entendu ↔ Coran, placement des coupures |
| `electron/pipeline/ctc.ts` | Alignement forcé CTC (Viterbi par lettre) pour les frontières sans pause |
| `electron/pipeline/quran.ts` | Texte du Coran normalisé |
| `electron/cli.ts`, `electron/eval.ts` | Outils : analyse en ligne de commande, mesure de précision |
| `shared/types.ts` | Types communs Electron / Angular |
| `src/app/services/splitter.service.ts` | État de l'interface (fichiers, réglages) |
| `src/app/home/` | Écran principal |
| `src/app/components/waveform/` | Forme d'onde interactive |

Modèles téléchargés dans `%APPDATA%\quran-verse-splitter\models`.
