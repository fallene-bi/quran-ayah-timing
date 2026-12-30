# Découpeur de versets

Application de bureau (Ionic Angular + Electron) qui découpe des récitations du Coran **verset par verset**, pour n'importe quelle sourate, avec plusieurs fichiers à la fois. La reconnaissance utilise les modèles Whisper affinés sur le Coran par **Tarteel** (`tarteel-ai/whisper-*-ar-quran`, licence Apache 2.0), exécutés sur le processeur, **entièrement hors ligne** : les modèles d'IA (~500 Mo : Whisper base et tiny, modèle d'alignement CTC) sont fournis avec l'application.

## Commandes

| Commande | Rôle |
|---|---|
| `npm install` | Dépendances (Electron, ffmpeg, transformers.js) |
| `npm run electron:dev` | Développement : `ng serve` + Electron avec rechargement |
| `npm run electron` | Compile puis lance l'application |
| `npm run dist` | Installateur Windows dans `release/` |
| `npm run analyze -- <fichier> [base\|tiny] [sourate] [verset]` | Analyse en ligne de commande (sans interface) |
| `npm run fetch:models` | Place les modèles d'IA dans `models/` (copiés depuis le cache de l'application ou téléchargés) ; embarqués par `npm run dist`, chargés sans réseau. Sans ce dossier (développement), les modèles sont téléchargés au premier usage |
| `npm run fetch:quran` | Retélécharge le texte du Coran (`electron/resources/quran.json`, déjà fourni) |
| `npm run test:pipeline` | Tests de l'alignement (récitations synthétiques, instantanés) et de la précision sur de vraies récitations (sautés si `electron/tests/audio/` est vide) |
| `node scripts/fetch-riwayat.mjs` | Retélécharge les textes Warsh et Qalûn (`electron/resources/quran-warsh.json`, `quran-qaloon.json`, déjà fournis) |

## Fonctionnement

**Analyse rapide (lecture Hafs, par défaut)** : 2 à 4 fois plus rapide, aussi précise.
- Un petit modèle (zipformer CTC de Noor, 31 symboles, int8, 36 Mo, licence MIT, `models/noor-ctc`) donne toutes les 20 ms la probabilité de chaque lettre, par morceaux de 4 à 10 s coupés dans les silences.
- Le passage récité (sourate, premiers et derniers versets) est trouvé à partir du texte lu au début et à la fin du fichier, ou imposé.
- Un alignement de Viterbi (faisceau) confronte les lettres au texte connu, en tenant compte de l'isti'adha, de la basmala, des lettres ou mots sautés et des reprises du récitateur.
- Les coupures suivent la même règle que ci-dessous (0,35 s avant la voix) ; début et fin de chaque verset sont pris sur les lettres vraiment entendues.
- Le gros modèle wav2vec2 ne contrôle que les débuts douteux (pas de silence net, lettres mal reconnues ou sautées, verset non entendu), sur ±2,6 s.
- Le minutage des mots sort du même alignement.
- Si le passage n'est pas trouvé ou si l'alignement est mauvais, l'analyse classique ci-dessous prend le relais. Elle sert aussi toujours pour Warsh et Qalûn (variable `QVS_ENGINE=whisper` pour la forcer).

**Analyse classique (Whisper Tarteel)** :

1. **Décodage** du fichier par ffmpeg (16 kHz mono).
2. **Pauses** : énergie du signal, seuil adapté au fichier (bruit de fond / voix).
3. **Morceaux** de ≤ 24 s coupés uniquement sur les pauses, transcrits par Tarteel.
4. **Alignement** du texte entendu sur les 6236 versets (distance d'édition par mots, tolérante aux erreurs) : la sourate et le verset de départ sont trouvés automatiquement ; un fichier peut contenir plusieurs sourates, commencer en cours de sourate, contenir l'isti'adha ou des répétitions. Texte de référence au choix : **Hafs, Warsh ou Qalûn** (textes du Complexe du roi Fahd, numérotation des versets de Hafs). Un passage répété (souvent en fin de sourate) n'allonge pas le dernier verset ; quand le récitateur reprend un verset depuis son début, la coupure se place sur la reprise.
5. **Coupures** : dans la pause entre deux versets (0,35 s avant la reprise de la voix, au plus la moitié du silence).
6. **Alignement fin (CTC)** quand deux versets s'enchaînent sans pause nette (aucune pause ≥ 0,45 s dans le morceau à cet endroit), sur ±4 s autour de la frontière estimée : un second modèle (wav2vec2 affiné sur le Coran, `mostafanewir70/quran-recitation-ctc-onnx`, Apache 2.0, ~240 Mo) place chaque lettre dans le temps, à partir du texte connu du morceau ; la coupure est posée entre la dernière lettre du verset et la première du suivant. Si cet alignement est peu sûr, le verset est marqué « à vérifier » dans l'interface.
7. **Minutage des mots** (en arrière-plan après l'analyse) : alignement CTC du texte exact de chaque verset sur son audio. Sert au karaoké et aux minutages par mot.
8. **Export** par ffmpeg (MP3, M4A, OGG, WAV), **verset par verset ou mot par mot** (`085001_001.mp3`…), 3 fichiers en parallèle, vidéo MP4 par verset en option (texte surligné mot à mot, images dessinées par l'interface et assemblées par ffmpeg), nom `001001.mp3` (EveryAyah) ou autre modèle, basmala à part (`…000`), collée au verset 1 ou retirée. **Volume égal** : le fichier source est mesuré une fois (EBU R128) et le même gain est appliqué à chaque verset pour viser −16 LUFS, crête ≤ −1 dBTP (les nuances du récitateur entre versets sont gardées). **Silences resserrés** : le silence du début et de la fin de chaque verset est retiré (seuil 25 dB sous le volume moyen ; 0,1 s gardée avant la voix, 0,25 s après), fondus posés sur les bords resserrés. Fichiers de minutage au choix : JSON (versets et mots), CSV, LRC enrichi (un horodatage par mot), étiquettes Audacity ; on peut n'exporter que les minutages.
9. **Vérification** : chaque fichier exporté est réécouté par Tarteel et comparé au verset attendu (début ou fin coupés, mots du verset voisin). Rapport : entier, à écouter (un mot douteux au bord), à corriger.
10. **Correction automatique** : pour un verset signalé, le texte du verset précédent, du verset et du suivant est réaligné (CTC) sur l'audio qui les couvre ; ses coupures sont replacées, puis seuls les fichiers modifiés sont réexportés et revérifiés (deux tours au plus).

**Traitement automatique** : « Ajouter un dossier » (sous-dossiers compris) puis « Tout traiter » : analyse, export, vérification et correction de chaque fichier, l'un après l'autre ; la liste affiche ensuite pour chaque fichier les versets entiers, à écouter et à corriger.

**Réanalyse instantanée** : la transcription de chaque fichier et les calculs du modèle CTC sont gardés en cache (`%APPDATA%\quran-verse-splitter\models\transcripts` et `…\ctc`, 400 Mo au plus) ; changer de sourate imposée, de lecture ou de réglage d'alignement ne prend que quelques secondes (Al-Buruj : 95 s → 5 s).

Dans l'interface : forme d'onde (frontières déplaçables à la souris, zoom à la molette), écoute de chaque verset, lecture mot à mot (mot surligné, clic sur un mot pour l'écouter), ajustement ±0,1 s, **versets manquants** (« Placer » à la tête de lecture : le verset prend la fin ou le début du segment voisin ; ou « Absent » s'il n'est pas dans l'enregistrement), **couper** un verset à la tête de lecture (la suite devient le verset voisin manquant), **fusionner** avec le suivant, **passage suivant à écouter** (`N`, `Maj+N` pour le précédent : coupure incertaine, verset signalé par la vérification ou peu reconnu, écouté 2 s de part et d'autre de la coupure en cause), annuler / rétablir (`Ctrl+Z` / `Ctrl+Y`), raccourcis `Espace`, `↑`/`↓`, `[`/`]`. Langues : français, arabe (de droite à gauche), anglais. Les fichiers, analyses et retouches sont enregistrés et retrouvés au lancement suivant (`%APPDATA%\quran-verse-splitter\session.json`).

## Précision mesurée

Analyse rapide contre analyse classique, Ali Jaber (QuranicAudio), cache vide, Ryzen 5 3500U ; écart des débuts de verset aux minutages de référence de quran-app :

| Sourate (durée) | Classique | Rapide | Écart médian classique → rapide | Écarts > 0,5 s |
|---|---|---|---|---|
| Al-Ikhlas (16 s) | 11,7 s | 3,2 s | 0,15 → 0,01 s | 0 → 0 |
| Al-Mulk (5 min 29) | 78,8 s | 36 à 49 s (selon la charge de la machine) | 0,23 → 0,25 s | 0 → 0 |
| Al-Kahf (24 min 55) | 597 s | 151 s | 0,21 → 0,12 s | 2 (jusqu'à 7,5 s) → 1 (1,1 s) |

(La référence coupe 0,1 s avant la voix, l'application 0,35 s : un écart d'environ 0,25 s est normal.)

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

Vitesse : environ 2,5 fois plus rapide que le temps réel sans CTC ; le CTC (modèle 4 bits, ~0,7 s de calcul par seconde d'audio) ne tourne que sur une fenêtre de ±4 s autour de chaque frontière sans pause nette (alignement à bords libres sur un texte un peu plus large), et ne repasse sur le morceau entier que si cette fenêtre ne donne pas un résultat sûr. Alignement fin d'Al-Mulk : 164 s → 43 s (analyse complète 165 s → 45 s hors transcription en cache), précision identique ; test sans pauses (pause minimale 3 s) : Al-Mulk 141 s → 97 s, An-Naba' 204 s → 174 s, Al-A'la inchangé (frontières trop serrées : les fenêtres couvrent le morceau). Mesuré sur un Ryzen 5 3500U : le GPU intégré (DirectML) est 4 fois plus lent que le processeur pour Whisper et ne fait pas tourner le modèle CTC ; traiter par lots ou en parallèle n'apporte presque rien (×1,14). Le processeur est la limite.

## Structure

| Chemin | Rôle |
|---|---|
| `electron/main.ts` | Fenêtre, dialogues, IPC, protocole `media://` pour l'écoute |
| `electron/preload.ts` | API `window.splitter` exposée à l'interface |
| `electron/worker.ts` | Worker de calcul : analyse, mots, vérification (file d'attente, modèles gardés en mémoire) |
| `electron/exporter.ts` | Export des versets, noms de fichiers, basmala, fichiers de minutage |
| `electron/pipeline/audio.ts` | ffmpeg, énergie, pauses, morceaux, découpe |
| `electron/pipeline/models.ts` | Modèles embarqués : chargement local sans réseau, sinon téléchargement |
| `electron/pipeline/noor.ts` | Petit modèle de Noor : spectrogramme, probabilités des lettres toutes les 20 ms |
| `electron/pipeline/fast.ts` | Analyse rapide (Hafs) : passage récité, Viterbi sur le texte, coupures, contrôle wav2vec2 des débuts douteux |
| `electron/pipeline/asr.ts` | Modèles Tarteel (transformers.js + onnxruntime-node) |
| `electron/pipeline/align.ts` | Alignement texte entendu ↔ Coran, placement des coupures |
| `electron/pipeline/ctc.ts` | Alignement forcé CTC (Viterbi par lettre) pour les frontières sans pause |
| `electron/pipeline/words.ts` | Minutage de chaque mot (CTC par verset) |
| `electron/pipeline/fix.ts` | Correction automatique des coupures signalées (CTC sur les versets voisins) |
| `electron/video.ts` | Assemblage des vidéos de versets (ffmpeg) |
| `electron/pipeline/verify.ts` | Vérification des fichiers exportés (retranscription + comparaison) |
| `electron/pipeline/quran.ts` | Texte du Coran normalisé |
| `electron/cli.ts`, `electron/eval.ts` | Outils : analyse en ligne de commande, mesure de précision |
| `electron/tests/` | Tests `node:test` : alignement synthétique, export, précision (minutages de référence dans `fixtures/`) |
| `shared/types.ts` | Types communs Electron / Angular |
| `src/app/services/splitter.service.ts` | État de l'interface : fichiers, réglages, session enregistrée, historique annuler/rétablir |
| `src/app/services/video-frames.ts` | Images des vidéos (texte arabe mis en forme par le navigateur) |
| `src/app/services/i18n.service.ts` | Textes de l'interface en français, arabe, anglais |
| `src/app/home/` | Écran principal |
| `src/app/components/waveform/` | Forme d'onde interactive |

Modèles embarqués dans `models/` (installateur : `resources\models`) ; à défaut, téléchargés dans `%APPDATA%\quran-verse-splitter\models`, où sont aussi gardés les caches de transcription et de CTC.
