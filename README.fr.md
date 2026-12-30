# Horodatage des versets — `quran-ayah-timing`

[English](README.md) | **Français**

**Vous donnez un fichier audio de récitation du Coran, l'application génère automatiquement l'horodatage de chaque verset et de chaque mot** : début et fin, en secondes, pour n'importe quel récitateur et n'importe quelle sourate. Elle peut aussi découper l'audio en un fichier par verset ou par mot.

**Tout tourne sur votre ordinateur, sans connexion** : aucun fichier audio n'est envoyé où que ce soit.

## Ce que fait l'application

1. **Importer** : choisir **plusieurs fichiers audio à la fois** (MP3, WAV, M4A, OGG, FLAC…), ou **un dossier** dont toutes les récitations sont ajoutées (sous-dossiers compris). Les fichiers peuvent aussi être glissés dans la fenêtre.
2. **Analyse automatique** : l'IA écoute la récitation, reconnaît la sourate et les versets récités, puis place le début et la fin de chaque verset, et de chaque mot. Aucune information à saisir : ni sourate, ni récitateur, ni verset de départ.
3. **Contrôle** (facultatif) : écouter chaque verset, suivre le karaoké mot à mot, déplacer une frontière à la souris.
4. **Export de l'horodatage** et, si vous le souhaitez, des fichiers audio découpés.

Extrait d'un horodatage généré pour Al-Ikhlas (`112.versets.json`, temps en secondes dans le fichier d'origine ; ici la basmala est collée au verset 1) :

```json
{
  "source": "112.mp3",
  "verses": [
    { "surah": 112, "surahName": "Al-Ikhlaas", "ayah": 1, "withBasmala": true, "start": 0, "end": 5.25,
      "words": [ { "text": "بِسْمِ", "start": 0.12, "end": 0.36 }, { "text": "اللَّهِ", "start": 0.46, "end": 0.88 }, "…" ] },
    "…"
  ]
}
```

## Fonctionnalités

- **N'importe quelle récitation** : la sourate et les versets sont reconnus seuls, même si le fichier commence en cours de sourate, enchaîne plusieurs sourates (même éloignées), contient l'isti'adha, la basmala ou des répétitions.
- **Horodatage par verset et par mot**, exporté en **JSON** (versets et mots), **CSV**, **LRC** (karaoké, un horodatage par mot) ou **étiquettes Audacity**.
- **Découpe audio** en option : un fichier par verset (`001001.mp3`, format EveryAyah) ou par mot (`085001_001.mp3`), en MP3, M4A, OGG ou WAV, volume égal (−16 LUFS), silences resserrés, basmala à part, collée au verset 1 ou retirée.
- Lectures **Hafs** (analyse rapide), **Warsh** et **Qalûn**.
- **Vérification** de chaque verset exporté (réécouté par l'IA) et **correction automatique** des frontières douteuses.
- **Plusieurs fichiers ou un dossier entier** en une fois : choisir plusieurs fichiers, ou un dossier (sous-dossiers compris), puis « Tout traiter » horodate chaque fichier l'un après l'autre.
- Édition : forme d'onde, écoute verset par verset, karaoké mot à mot, ajustement des frontières (±0,1 s, glisser à la souris), versets manquants à placer, annuler / rétablir, raccourcis clavier.
- Interface en français, anglais et arabe (de droite à gauche).

## Précision et temps estimé

**Précision** (début de chaque verset comparé à des minutages de référence publiés : mp3quran.net pour Al-Mulk et Al-A'la, minutages d'Ali Jaber pour Al-Kahf) :

| Récitation | Versets trouvés | Écart médian | Écarts > 0,5 s |
|---|---|---|---|
| Ash-Shuraim — Al-Mulk | 30/30 | 0,10 s | 0 |
| Al-Minshawi — Al-A'la | 19/19 | 0,08 s | 0 |
| Ali Jaber — Al-Kahf (24 min 55) | — | 0,12 s | 1 (1,1 s) |

En pratique, la frontière tombe le plus souvent à un dixième de seconde près, dans la pause entre deux versets. Les versets douteux sont signalés « à vérifier » dans l'interface. La précision du minutage **des mots** n'a pas été mesurée contre une référence : elle est à contrôler à l'écoute (karaoké).

**Temps estimé** (ordinateur portable, processeur Ryzen 5 3500U, calcul sur le processeur, première analyse d'un fichier) :

| Récitation (durée) | Horodatage des versets | Horodatage des mots |
|---|---|---|
| Al-Ikhlas (16 s) | 2 s | 10 s |
| Al-A'la (1 min 56) | 7 s | 1 min 08 |
| Al-Mulk (4 min 33) | 21 s | 3 min 00 |
| Al-Kahf (24 min 55) | 2 min 30 | ≈ 16 min (estimé) |

- **Versets** : compter environ **1 minute de calcul pour 15 minutes de récitation** (Hafs, analyse rapide). Warsh et Qalûn passent par l'analyse classique, environ 4 fois plus lente.
- **Mots** : environ **les deux tiers de la durée de l'audio**. Ce calcul se fait en arrière-plan après l'horodatage des versets : on peut déjà écouter, corriger et exporter les versets pendant ce temps.
- Une nouvelle analyse du même fichier (autre lecture, autre sourate imposée) ne prend que quelques secondes : les calculs sont gardés en cache.
- Un processeur de bureau récent va nettement plus vite ; le temps reste proportionnel à la durée de l'audio.

## Utilisation

### Application de bureau

- **Windows** : installateur `Horodatage des versets Setup x.y.z.exe` (onglet *Releases* du dépôt, ou à construire avec `npm run dist`). Les modèles d'IA sont inclus (~700 Mo) : aucun téléchargement après l'installation.
- **Depuis les sources** : `npm install` puis `npm run electron`. Développé et testé sous Windows ; macOS et Linux devraient fonctionner (Electron, Node et ffmpeg y existent) mais n'ont pas été essayés.

### Dans le navigateur

```bash
npm install
npm run web
```

`npm run web` compile l'interface et lance un **serveur local** (`http://127.0.0.1:5178`), puis ouvre le navigateur. Le moteur (modèles d'IA, ffmpeg, export) tourne sur votre ordinateur, exactement comme dans l'application de bureau ; seule l'interface est dans le navigateur.

- Les fichiers choisis ou déposés sont copiés dans le dossier de travail de l'application (`…/quran-ayah-timing/uploads`), l'horodatage et les versets découpés sont écrits dans le dossier d'export choisi (par défaut `~/Music/Versets`).
- Le serveur n'écoute que sur `127.0.0.1` (inaccessible depuis le réseau) ; chaque appel porte un jeton tiré au lancement, connu de la seule page servie.
- Variables : `PORT` (défaut `5178`), `QVS_NO_OPEN=1` (ne pas ouvrir le navigateur). `npm run web:serve` relance le serveur sans recompiler.
- Ce n'est pas un site hébergé : chacun lance le serveur sur sa propre machine.

### Prérequis (depuis les sources)

- [Node.js](https://nodejs.org/) 22 ou plus récent.
- ~1 Go d'espace disque pour les modèles. `npm run fetch:models` les place dans `models/` ; sans cela, ils sont téléchargés depuis Hugging Face au premier usage, puis gardés en cache.
- ffmpeg est fourni par la dépendance `ffmpeg-static` : rien à installer.

## Commandes

| Commande | Rôle |
|---|---|
| `npm install` | Dépendances (Electron, ffmpeg, transformers.js, onnxruntime) |
| `npm run electron` | Compile puis lance l'application de bureau |
| `npm run electron:dev` | Développement : `ng serve` + Electron avec rechargement |
| `npm run web` | Compile puis lance la version navigateur (serveur local) |
| `npm run dist` | Installateur Windows dans `release/` (modèles inclus) |
| `npm run analyze -- <fichier> [base\|tiny] [sourate] [verset]` | Analyse en ligne de commande, sans interface |
| `npm run fetch:models` | Place les modèles d'IA dans `models/` (copiés depuis le cache de l'application ou téléchargés) |
| `npm run fetch:quran` | Retélécharge le texte du Coran (`electron/resources/quran.json`, déjà fourni) |
| `node scripts/fetch-riwayat.mjs` | Retélécharge les textes Warsh et Qalûn (déjà fournis) |
| `npm run test:pipeline` | Tests de l'alignement et de la précision sur de vraies récitations (sautés si `electron/tests/audio/` est vide) |

## Modèles d'IA et données

Le code de ce dépôt est sous **licence MIT**. Les modèles et les textes utilisés gardent **leurs propres licences**, résumées ici (vérifiées sur Hugging Face en décembre 2026 ; reportez-vous aux pages d'origine).

| Rôle | Modèle (Hugging Face) | Origine | Licence |
|---|---|---|---|
| Analyse rapide (Hafs) : probabilité de chaque lettre | [`Abdou/quran-asr-small`](https://huggingface.co/Abdou/quran-asr-small) — CTC, int8, 36 Mo, fourni dans `models/noor-ctc/` | entraîné sur EveryAyah, [`tarteel-ai/tlog`](https://huggingface.co/datasets/tarteel-ai/tlog) (CC BY 4.0) et `IqraEval/Iqra_train` (CC BY-NC 4.0) | **MIT** (code et poids) ; les données d'entraînement ont leurs propres conditions |
| Analyse classique, vérification (modèle « base ») | [`Mustanad/whisper-base-ar-quran-onnx`](https://huggingface.co/Mustanad/whisper-base-ar-quran-onnx) | conversion ONNX de [`tarteel-ai/whisper-base-ar-quran`](https://huggingface.co/tarteel-ai/whisper-base-ar-quran), lui-même affiné depuis `openai/whisper-base` | **Apache 2.0** |
| Analyse classique (modèle « tiny », plus léger) | [`omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx`](https://huggingface.co/omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx) | conversion ONNX de [`tarteel-ai/whisper-tiny-ar-quran`](https://huggingface.co/tarteel-ai/whisper-tiny-ar-quran) (Apache 2.0) | **aucune licence déclarée** pour la conversion ; modèle d'origine sous Apache 2.0 |
| Alignement fin (CTC) : débuts douteux, minutage des mots, correction | [`mostafanewir70/quran-recitation-ctc-onnx`](https://huggingface.co/mostafanewir70/quran-recitation-ctc-onnx) (4 bits, ~240 Mo) | dérivé de [`rabah2026/wav2vec2-large-xlsr-53-arabic-quran-v_final`](https://huggingface.co/rabah2026/wav2vec2-large-xlsr-53-arabic-quran-v_final) | déclaré Apache 2.0, mais **le modèle de base est sous CC BY-NC 4.0 (usage non commercial)** |

> ⚠️ **Usage commercial** : à cause du modèle wav2vec2 ci-dessus (base CC BY-NC 4.0), l'installateur et toute distribution qui l'inclut sont à réserver à un **usage non commercial**. Le code MIT, lui, est librement réutilisable.

| Données | Source | Conditions |
|---|---|---|
| Texte du Coran (Hafs), `electron/resources/quran.json` | [Tanzil](https://tanzil.net) (éditions *quran-simple* et *quran-simple-clean*), via [api.alquran.cloud](https://alquran.cloud/api) | [conditions de Tanzil](https://tanzil.net/docs/Text_License) : texte copié tel quel, avec mention de la source ; seule la basmala du verset 1 est rangée à part (verset 0) |
| Textes Warsh et Qalûn, `electron/resources/quran-warsh.json`, `quran-qaloon.json` | Complexe du roi Fahd (KFGQPC), via [`fawazahmed0/quran-api`](https://github.com/fawazahmed0/quran-api) | conditions des éditions d'origine |
| Minutages de référence des tests, `electron/tests/fixtures/` | [mp3quran.net](https://mp3quran.net) | données de test uniquement ; les enregistrements ne sont pas fournis |
| Police arabe | [Amiri Quran](https://github.com/aliftype/amiri) (`@fontsource/amiri-quran`) | SIL Open Font License 1.1 |
| ffmpeg | [`ffmpeg-static`](https://github.com/eugeneware/ffmpeg-static) | **GPL-3.0** : le binaire ffmpeg est un programme séparé, appelé en ligne de commande ; l'installateur le contient, avec sa licence (`ffmpeg.exe.LICENSE`) |
| Exécution des modèles | [transformers.js](https://github.com/huggingface/transformers.js), [onnxruntime](https://github.com/microsoft/onnxruntime) | Apache 2.0, MIT |

## Fonctionnement

**Analyse rapide (lecture Hafs, par défaut)** : 2 à 4 fois plus rapide, aussi précise.
- Un petit modèle CTC (`Abdou/quran-asr-small`, 31 symboles, int8, 36 Mo, licence MIT, `models/noor-ctc`) donne toutes les 20 ms la probabilité de chaque lettre, par morceaux de 4 à 10 s coupés dans les silences.
- Le passage récité (sourate, premiers et derniers versets) est trouvé à partir du texte lu au début et à la fin du fichier, ou imposé. Chaque morceau est aussi situé dans le Coran : un fichier qui enchaîne des sourates éloignées (Al-Fatiha puis une sourate, Al-Kawthar puis Al-Ikhlas…) est découpé en plusieurs passages, reliés par un saut dans l'alignement.
- Un alignement de Viterbi (faisceau) confronte les lettres au texte connu, en tenant compte de l'isti'adha, de la basmala, des lettres ou mots sautés et des reprises du récitateur.
- Les coupures suivent la même règle que ci-dessous (0,35 s avant la voix) ; début et fin de chaque verset sont pris sur les lettres vraiment entendues.
- Le gros modèle wav2vec2 ne contrôle que les débuts douteux (pas de silence net, lettres mal reconnues ou sautées, verset non entendu), sur ±2,6 s.
- Le minutage des mots est calculé ensuite, en arrière-plan, par le modèle wav2vec2 (point 7 ci-dessous).
- Si le passage n'est pas trouvé ou si l'alignement est mauvais, l'analyse classique ci-dessous prend le relais. Elle sert aussi toujours pour Warsh et Qalûn (variable `QVS_ENGINE=whisper` pour la forcer).

**Analyse classique (Whisper Tarteel)** :

1. **Décodage** du fichier par ffmpeg (16 kHz mono).
2. **Pauses** : énergie du signal, seuil adapté au fichier (bruit de fond / voix).
3. **Morceaux** de ≤ 24 s coupés uniquement sur les pauses, transcrits par Tarteel.
4. **Alignement** du texte entendu sur les 6236 versets (distance d'édition par mots, tolérante aux erreurs) : la sourate et le verset de départ sont trouvés automatiquement ; un fichier peut contenir plusieurs sourates, commencer en cours de sourate, contenir l'isti'adha ou des répétitions. Texte de référence au choix : **Hafs, Warsh ou Qalûn** (textes du Complexe du roi Fahd, numérotation des versets de Hafs). Un passage répété (souvent en fin de sourate) n'allonge pas le dernier verset ; quand le récitateur reprend un verset depuis son début, la coupure se place sur la reprise.
5. **Coupures** : dans la pause entre deux versets (0,35 s avant la reprise de la voix, au plus la moitié du silence).
6. **Alignement fin (CTC)** quand deux versets s'enchaînent sans pause nette (aucune pause ≥ 0,45 s dans le morceau à cet endroit), sur ±4 s autour de la frontière estimée : un second modèle (wav2vec2 affiné sur le Coran, `mostafanewir70/quran-recitation-ctc-onnx`, ~240 Mo, voir sa licence plus haut) place chaque lettre dans le temps, à partir du texte connu du morceau ; la coupure est posée entre la dernière lettre du verset et la première du suivant. Si cet alignement est peu sûr, le verset est marqué « à vérifier » dans l'interface.
7. **Minutage des mots** (en arrière-plan après l'analyse) : alignement CTC du texte exact de chaque verset sur son audio. Sert au karaoké et aux minutages par mot.
8. **Export** par ffmpeg (MP3, M4A, OGG, WAV), **verset par verset ou mot par mot** (`085001_001.mp3`…), 3 fichiers en parallèle, nom `001001.mp3` (EveryAyah) ou autre modèle, basmala à part (`…000`), collée au verset 1 ou retirée. **Volume égal** : le fichier source est mesuré une fois (EBU R128) et le même gain est appliqué à chaque verset pour viser −16 LUFS, crête ≤ −1 dBTP (les nuances du récitateur entre versets sont gardées). **Silences resserrés** : le silence du début et de la fin de chaque verset est retiré (seuil 25 dB sous le volume moyen ; 0,1 s gardée avant la voix, 0,25 s après), fondus posés sur les bords resserrés. Fichier de minutage JSON (versets et mots) en option. Les réglages techniques (modèle, pause minimale, alignement CTC, fondu de 15 ms) ont des valeurs fixes : l'interface ne garde que la langue, la lecture (riwaya) et les choix d'export utiles.
9. **Vérification** : chaque fichier exporté est réécouté par Tarteel et comparé au verset attendu (début ou fin coupés, mots du verset voisin). Rapport : entier, à écouter (un mot douteux au bord), à corriger.
10. **Correction automatique** : pour un verset signalé, le texte du verset précédent, du verset et du suivant est réaligné (CTC) sur l'audio qui les couvre ; ses coupures sont replacées, puis seuls les fichiers modifiés sont réexportés et revérifiés (deux tours au plus).

**Traitement automatique** : « Ajouter un dossier » (sous-dossiers compris) puis « Tout traiter » : analyse, export, vérification et correction de chaque fichier, l'un après l'autre ; la liste affiche ensuite pour chaque fichier les versets entiers, à écouter et à corriger.

**Réanalyse instantanée** : la transcription de chaque fichier et les calculs du modèle CTC sont gardés en cache (`%APPDATA%\quran-ayah-timing\models\transcripts` et `…\ctc`, 400 Mo au plus) ; changer de sourate imposée, de lecture ou de réglage d'alignement ne prend que quelques secondes (Al-Buruj : 95 s → 5 s).

Dans l'interface : forme d'onde (frontières déplaçables à la souris, zoom à la molette), écoute de chaque verset, lecture mot à mot (mot surligné, clic sur un mot pour l'écouter), ajustement ±0,1 s, **versets manquants** (« Placer » à la tête de lecture : le verset prend la fin ou le début du segment voisin ; ou « Absent » s'il n'est pas dans l'enregistrement), **passage suivant à écouter** (`N`, `Maj+N` pour le précédent : coupure incertaine, verset signalé par la vérification ou peu reconnu, écouté 2 s de part et d'autre de la coupure en cause), annuler / rétablir (`Ctrl+Z` / `Ctrl+Y`), raccourcis `Espace`, `↑`/`↓`, `[`/`]`. Langues : français, arabe (de droite à gauche), anglais. Les fichiers, analyses et retouches sont enregistrés et retrouvés au lancement suivant (`%APPDATA%\quran-ayah-timing\session.json`).


## Mesures détaillées

Analyse rapide contre analyse classique, Ali Jaber (QuranicAudio), cache vide, Ryzen 5 3500U ; écart des débuts de verset aux minutages de référence d'Ali Jaber :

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
| `electron/main.ts` | Application de bureau : fenêtre, dialogues, IPC, protocole `media://` pour l'écoute |
| `electron/server.ts` | Version navigateur : serveur local (interface, appels du moteur, envoi des fichiers, avancement en direct) |
| `electron/backend.ts` | Partie commune aux deux : worker de calcul, appels du moteur, lecture des fichiers audio par plages |
| `electron/preload.ts` | API `window.splitter` exposée à l'interface (bureau) |
| `src/app/services/web-api.ts` | La même API dans le navigateur, branchée sur le serveur local |
| `electron/worker.ts` | Worker de calcul : analyse, mots, vérification (file d'attente, modèles gardés en mémoire) |
| `electron/exporter.ts` | Export des versets, noms de fichiers, basmala, fichiers de minutage |
| `electron/pipeline/audio.ts` | ffmpeg, énergie, pauses, morceaux, découpe |
| `electron/pipeline/models.ts` | Modèles embarqués : chargement local sans réseau, sinon téléchargement |
| `electron/pipeline/noor.ts` | Petit modèle CTC : spectrogramme, probabilités des lettres toutes les 20 ms |
| `electron/pipeline/fast.ts` | Analyse rapide (Hafs) : passages récités, Viterbi sur le texte, coupures, contrôle wav2vec2 des débuts douteux |
| `electron/pipeline/asr.ts` | Modèles Whisper de Tarteel (transformers.js + onnxruntime-node) |
| `electron/pipeline/align.ts` | Alignement texte entendu ↔ Coran, placement des coupures |
| `electron/pipeline/ctc.ts` | Alignement forcé CTC (Viterbi par lettre) pour les frontières sans pause |
| `electron/pipeline/words.ts` | Minutage de chaque mot (CTC par verset) |
| `electron/pipeline/fix.ts` | Correction automatique des coupures signalées |
| `electron/pipeline/verify.ts` | Vérification des fichiers exportés (retranscription + comparaison) |
| `electron/pipeline/quran.ts` | Texte du Coran normalisé |
| `electron/cli.ts`, `electron/eval.ts` | Outils : analyse en ligne de commande, mesure de précision |
| `electron/tests/` | Tests `node:test` : alignement synthétique, export, précision |
| `shared/types.ts` | Types communs moteur / interface |
| `src/app/services/splitter.service.ts` | État de l'interface : fichiers, réglages, session enregistrée, annuler / rétablir |
| `src/app/services/i18n.service.ts` | Textes de l'interface en français, arabe, anglais |
| `src/app/home/` | Écran principal |
| `src/app/components/waveform/` | Forme d'onde interactive |

Données de l'application : `%APPDATA%\quran-ayah-timing` (Windows), `~/Library/Application Support/quran-ayah-timing` (macOS), `~/.config/quran-ayah-timing` (Linux) — repris automatiquement de l'ancien dossier `quran-verse-splitter` s'il existe — modèles en cache, caches de transcription et de CTC (400 Mo au plus), session (`session.json` pour le bureau, `session-web.json` pour le navigateur), fichiers envoyés depuis le navigateur (`uploads/`).

## Contribuer

Les rapports de bugs et propositions sont les bienvenus (onglet *Issues*). Avant une contribution : `npm run lint` pour le style, `npm run test:pipeline` pour le moteur. Pour les tests de précision, placez vos propres enregistrements dans `electron/tests/audio/` (non versionnés).

## Licence

Code : [MIT](LICENSE) © 2026 Abdoulaye Fall. Modèles d'IA et textes : voir [Modèles d'IA et données](#modèles-dia-et-données).
