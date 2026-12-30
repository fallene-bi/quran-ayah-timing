# Quran Ayah Timing — `quran-ayah-timing`

**English** | [Français](README.fr.md)

**Give it an audio file of a Quran recitation, and the app automatically generates the timestamps of every verse (ayah) and every word**: start and end, in seconds, for any reciter and any surah. It can also cut the audio into one file per verse or per word.

**Everything runs on your computer, offline**: no audio file is ever sent anywhere.

## What the app does

1. **Import**: pick **several audio files at once** (MP3, WAV, M4A, OGG, FLAC…), or **a folder** whose recitations are all added (subfolders included). Files can also be dragged into the window.
2. **Automatic analysis**: the AI listens to the recitation, recognizes the surah and the verses recited, then places the start and end of every verse, and of every word. Nothing to type in: no surah, no reciter, no starting verse.
3. **Review** (optional): listen to each verse, follow the word-by-word karaoke, drag a boundary with the mouse.
4. **Export the timestamps** and, if you want, the cut audio files.

Excerpt of the timestamps generated for Al-Ikhlas (`112.versets.json`, times in seconds in the original file; here the basmala is attached to verse 1):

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

## Features

- **Any recitation**: the surah and verses are recognized automatically, even when the file starts mid-surah, chains several surahs (even far apart), or contains the isti'adha, the basmala or repetitions.
- **Verse and word timestamps**, exported as **JSON** (verses and words), **CSV**, **LRC** (karaoke, one timestamp per word) or **Audacity labels**.
- **Optional audio cutting**: one file per verse (`001001.mp3`, EveryAyah naming) or per word (`085001_001.mp3`), as MP3, M4A, OGG or WAV, even loudness (−16 LUFS), trimmed silences, basmala as its own file, attached to verse 1 or removed.
- **Hafs** (fast analysis), **Warsh** and **Qalun** readings.
- **Verification** of every exported verse (listened to again by the AI) and **automatic correction** of doubtful boundaries.
- **Several files or a whole folder** at once: pick several files, or a folder (subfolders included), then "Process all" timestamps each file, one after the other.
- Editing: waveform, verse-by-verse playback, word-by-word karaoke, boundary adjustment (±0.1 s, drag with the mouse), missing verses to place, undo / redo, keyboard shortcuts.
- Interface in English, French and Arabic (right to left).

## Accuracy and estimated time

**Accuracy** (start of each verse compared with published reference timings: mp3quran.net for Al-Mulk and Al-A'la, Ali Jaber timings for Al-Kahf):

| Recitation | Verses found | Median gap | Gaps > 0.5 s |
|---|---|---|---|
| Ash-Shuraim — Al-Mulk | 30/30 | 0.10 s | 0 |
| Al-Minshawi — Al-A'la | 19/19 | 0.08 s | 0 |
| Ali Jaber — Al-Kahf (24 min 55) | — | 0.12 s | 1 (1.1 s) |

In practice, the boundary usually lands within a tenth of a second, in the pause between two verses. Doubtful verses are flagged "to check" in the interface. The accuracy of **word** timestamps has not been measured against a reference: check it by ear (karaoke).

**Estimated time** (laptop, Ryzen 5 3500U, computed on the CPU, first analysis of a file):

| Recitation (length) | Verse timestamps | Word timestamps |
|---|---|---|
| Al-Ikhlas (16 s) | 2 s | 10 s |
| Al-A'la (1 min 56) | 7 s | 1 min 08 |
| Al-Mulk (4 min 33) | 21 s | 3 min 00 |
| Al-Kahf (24 min 55) | 2 min 30 | ≈ 16 min (estimated) |

- **Verses**: about **1 minute of computing per 15 minutes of recitation** (Hafs, fast analysis). Warsh and Qalun use the classic analysis, about 4 times slower.
- **Words**: about **two thirds of the audio length**. This runs in the background after the verse timestamps: you can already listen to, correct and export the verses meanwhile.
- Analyzing the same file again (another reading, another forced surah) takes only a few seconds: computations are cached.
- A recent desktop CPU is noticeably faster; time stays proportional to the audio length.

## Usage

### Desktop app

- **Windows**: installer `Horodatage des versets Setup x.y.z.exe` (*Releases* tab of the repository, or build it with `npm run dist`). The AI models are included (~700 MB): nothing to download after installing.
- **From source**: `npm install` then `npm run electron`. Developed and tested on Windows; macOS and Linux should work (Electron, Node and ffmpeg exist there) but have not been tried.

### In the browser

```bash
npm install
npm run web
```

`npm run web` builds the interface and starts a **local server** (`http://127.0.0.1:5178`), then opens the browser. The engine (AI models, ffmpeg, export) runs on your computer, exactly as in the desktop app; only the interface is in the browser.

- Picked or dropped files are copied into the app's working folder (`…/quran-ayah-timing/uploads`); timestamps and cut verses are written to the chosen export folder (default `~/Music/Versets`).
- The server only listens on `127.0.0.1` (unreachable from the network); every call carries a token drawn at startup, known only to the served page.
- Variables: `PORT` (default `5178`), `QVS_NO_OPEN=1` (don't open the browser). `npm run web:serve` restarts the server without rebuilding.
- This is not a hosted website: everyone runs the server on their own machine.

### Requirements (from source)

- [Node.js](https://nodejs.org/) 22 or newer.
- ~1 GB of disk space for the models. `npm run fetch:models` puts them in `models/`; otherwise they are downloaded from Hugging Face on first use, then cached.
- ffmpeg comes with the `ffmpeg-static` dependency: nothing to install.

## Commands

| Command | Purpose |
|---|---|
| `npm install` | Dependencies (Electron, ffmpeg, transformers.js, onnxruntime) |
| `npm run electron` | Build then launch the desktop app |
| `npm run electron:dev` | Development: `ng serve` + Electron with reload |
| `npm run web` | Build then launch the browser version (local server) |
| `npm run dist` | Windows installer in `release/` (models included) |
| `npm run analyze -- <file> [base\|tiny] [surah] [ayah]` | Command-line analysis, no interface |
| `npm run fetch:models` | Put the AI models in `models/` (copied from the app cache or downloaded) |
| `npm run fetch:quran` | Download the Quran text again (`electron/resources/quran.json`, already included) |
| `node scripts/fetch-riwayat.mjs` | Download the Warsh and Qalun texts again (already included) |
| `npm run test:pipeline` | Alignment and accuracy tests on real recitations (skipped if `electron/tests/audio/` is empty) |

## AI models and data

The code in this repository is under the **MIT license**. The models and texts it uses keep **their own licenses**, summarized here (checked on Hugging Face in December 2026; refer to the original pages).

| Role | Model (Hugging Face) | Origin | License |
|---|---|---|---|
| Fast analysis (Hafs): probability of each letter | [`Abdou/quran-asr-small`](https://huggingface.co/Abdou/quran-asr-small) — CTC, int8, 36 MB, included in `models/noor-ctc/` | trained on EveryAyah, [`tarteel-ai/tlog`](https://huggingface.co/datasets/tarteel-ai/tlog) (CC BY 4.0) and `IqraEval/Iqra_train` (CC BY-NC 4.0) | **MIT** (code and weights); the training data has its own terms |
| Classic analysis, verification ("base" model) | [`Mustanad/whisper-base-ar-quran-onnx`](https://huggingface.co/Mustanad/whisper-base-ar-quran-onnx) | ONNX conversion of [`tarteel-ai/whisper-base-ar-quran`](https://huggingface.co/tarteel-ai/whisper-base-ar-quran), itself fine-tuned from `openai/whisper-base` | **Apache 2.0** |
| Classic analysis ("tiny" model, lighter) | [`omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx`](https://huggingface.co/omartariq612/tarteel-ai-whisper-tiny-ar-quran-onnx) | ONNX conversion of [`tarteel-ai/whisper-tiny-ar-quran`](https://huggingface.co/tarteel-ai/whisper-tiny-ar-quran) (Apache 2.0) | **no license declared** for the conversion; original model under Apache 2.0 |
| Fine alignment (CTC): doubtful starts, word timestamps, correction | [`mostafanewir70/quran-recitation-ctc-onnx`](https://huggingface.co/mostafanewir70/quran-recitation-ctc-onnx) (4-bit, ~240 MB) | derived from [`rabah2026/wav2vec2-large-xlsr-53-arabic-quran-v_final`](https://huggingface.co/rabah2026/wav2vec2-large-xlsr-53-arabic-quran-v_final) | declared Apache 2.0, but **the base model is CC BY-NC 4.0 (non-commercial use)** |

> ⚠️ **Commercial use**: because of the wav2vec2 model above (CC BY-NC 4.0 base), the installer and any distribution that includes it are for **non-commercial use** only. The MIT code itself is freely reusable.

| Data | Source | Terms |
|---|---|---|
| Quran text (Hafs), `electron/resources/quran.json` | [Tanzil](https://tanzil.net) (*quran-simple* and *quran-simple-clean* editions), via [api.alquran.cloud](https://alquran.cloud/api) | [Tanzil terms](https://tanzil.net/docs/Text_License): text copied verbatim, with source attribution; only the basmala of verse 1 is stored separately (verse 0) |
| Warsh and Qalun texts, `electron/resources/quran-warsh.json`, `quran-qaloon.json` | King Fahd Complex (KFGQPC), via [`fawazahmed0/quran-api`](https://github.com/fawazahmed0/quran-api) | terms of the original editions |
| Reference timings for tests, `electron/tests/fixtures/` | [mp3quran.net](https://mp3quran.net) | test data only; the recordings are not included |
| Arabic font | [Amiri Quran](https://github.com/aliftype/amiri) (`@fontsource/amiri-quran`) | SIL Open Font License 1.1 |
| ffmpeg | [`ffmpeg-static`](https://github.com/eugeneware/ffmpeg-static) | **GPL-3.0**: the ffmpeg binary is a separate program, run from the command line; the installer ships it with its license (`ffmpeg.exe.LICENSE`) |
| Model runtime | [transformers.js](https://github.com/huggingface/transformers.js), [onnxruntime](https://github.com/microsoft/onnxruntime) | Apache 2.0, MIT |

## How it works

**Fast analysis (Hafs reading, default)**: 2 to 4 times faster, just as accurate.
- A small CTC model (`Abdou/quran-asr-small`, 31 symbols, int8, 36 MB, MIT license, `models/noor-ctc`) gives the probability of each letter every 20 ms, on 4 to 10 s chunks cut in silences.
- The recited passage (surah, first and last verses) is found from the text heard at the start and end of the file, or forced. Each chunk is also located in the Quran: a file that chains surahs far apart (Al-Fatiha then another surah, Al-Kawthar then Al-Ikhlas…) is split into several passages, linked by a jump in the alignment.
- A beam Viterbi alignment matches the letters against the known text, taking into account the isti'adha, the basmala, skipped letters or words, and the reciter going back.
- Boundaries follow the same rule as below (0.35 s before the voice); the start and end of each verse come from the letters actually heard.
- The large wav2vec2 model only checks doubtful starts (no clear silence, badly recognized or skipped letters, verse not heard), over ±2.6 s.
- Word timestamps are computed afterwards, in the background, by the wav2vec2 model (step 7 below).
- If the passage is not found or the alignment is poor, the classic analysis below takes over. It is also always used for Warsh and Qalun (variable `QVS_ENGINE=whisper` to force it).

**Classic analysis (Tarteel Whisper)**:

1. **Decoding** of the file by ffmpeg (16 kHz mono).
2. **Pauses**: signal energy, threshold adapted to the file (background noise / voice).
3. **Chunks** of ≤ 24 s cut only at pauses, transcribed by Tarteel.
4. **Alignment** of the heard text against the 6236 verses (word edit distance, error tolerant): the surah and starting verse are found automatically; a file can contain several surahs, start mid-surah, contain the isti'adha or repetitions. Reference text: **Hafs, Warsh or Qalun** (King Fahd Complex texts, Hafs verse numbering). A repeated passage (often at the end of a surah) does not lengthen the last verse; when the reciter restarts a verse from its beginning, the boundary goes on the restart.
5. **Boundaries**: in the pause between two verses (0.35 s before the voice resumes, at most half of the silence).
6. **Fine alignment (CTC)** when two verses run together without a clear pause (no pause ≥ 0.45 s in the chunk at that point), over ±4 s around the estimated boundary: a second model (wav2vec2 fine-tuned on the Quran, `mostafanewir70/quran-recitation-ctc-onnx`, ~240 MB, see its license above) places each letter in time, from the known text of the chunk; the boundary goes between the last letter of the verse and the first of the next. If this alignment is unsure, the verse is flagged "to check" in the interface.
7. **Word timestamps** (in the background after the analysis): CTC alignment of the exact text of each verse on its audio. Used for karaoke and word timestamps.
8. **Export** by ffmpeg (MP3, M4A, OGG, WAV), **verse by verse or word by word** (`085001_001.mp3`…), 3 files in parallel, `001001.mp3` naming (EveryAyah) or another pattern, basmala as its own file (`…000`), attached to verse 1 or removed. **Even loudness**: the source file is measured once (EBU R128) and the same gain is applied to every verse to target −16 LUFS, peak ≤ −1 dBTP (the reciter's dynamics between verses are kept). **Trimmed silences**: silence at the start and end of each verse is removed (threshold 25 dB below the mean level; 0.1 s kept before the voice, 0.25 s after), with fades on the trimmed edges. Optional JSON timing file (verses and words). Technical settings (model, minimum pause, CTC alignment, 15 ms fade) have fixed values: the interface only keeps the language, the reading (riwaya) and the useful export choices.
9. **Verification**: each exported file is listened to again by Tarteel and compared with the expected verse (cut start or end, words from the neighbouring verse). Report: complete, to listen to (one doubtful word at the edge), to fix.
10. **Automatic correction**: for a flagged verse, the text of the previous verse, the verse and the next one is realigned (CTC) on the audio covering them; its boundaries are moved, then only the changed files are exported and checked again (two rounds at most).

**Batch processing**: "Add a folder" (subfolders included) then "Process all": analysis, export, verification and correction of each file, one after the other; the list then shows, for each file, the complete verses, those to listen to and those to fix.

**Instant re-analysis**: each file's transcription and the CTC model's computations are cached (`%APPDATA%\quran-ayah-timing\models\transcripts` and `…\ctc`, 400 MB at most); changing the forced surah, the reading or an alignment setting only takes a few seconds (Al-Buruj: 95 s → 5 s).

In the interface: waveform (boundaries draggable with the mouse, zoom with the wheel), playback of each verse, word-by-word playback (highlighted word, click a word to hear it), ±0.1 s adjustment, **missing verses** ("Place" at the playhead: the verse takes the end or start of the neighbouring segment; or "Absent" if it isn't in the recording), **next passage to check** (`N`, `Shift+N` for the previous one: uncertain boundary, verse flagged by verification or poorly recognized, played 2 s on each side of the boundary in question), undo / redo (`Ctrl+Z` / `Ctrl+Y`), shortcuts `Space`, `↑`/`↓`, `[`/`]`. Languages: English, French, Arabic (right to left). Files, analyses and edits are saved and restored at the next launch (`%APPDATA%\quran-ayah-timing\session.json`).

## Detailed measurements

Fast analysis versus classic analysis, Ali Jaber (QuranicAudio), empty cache, Ryzen 5 3500U; gap between verse starts and Ali Jaber's reference timings:

| Surah (length) | Classic | Fast | Median gap classic → fast | Gaps > 0.5 s |
|---|---|---|---|---|
| Al-Ikhlas (16 s) | 11.7 s | 3.2 s | 0.15 → 0.01 s | 0 → 0 |
| Al-Mulk (5 min 29) | 78.8 s | 36 to 49 s (depending on machine load) | 0.23 → 0.25 s | 0 → 0 |
| Al-Kahf (24 min 55) | 597 s | 151 s | 0.21 → 0.12 s | 2 (up to 7.5 s) → 1 (1.1 s) |

(The reference cuts 0.1 s before the voice, the app 0.35 s: a gap of about 0.25 s is normal.)

Comparison with mp3quran.net timings (base model):

| Recitation | Verses found | Median gap |
|---|---|---|
| Ash-Shuraim — Al-Mulk | 30/30 | 0.12 s |
| Al-Minshawi — Al-A'la | 19/19 | 0.11 s |
| Al-Muaiqly — An-Naba' | 40/40 | 0.8 s (the reference cuts at the end of the previous verse, here 0.35 s before the voice) |

Verses chained without a pause (test: minimum pause forced to 3 s) — boundaries without a clear pause:

| Recitation | Without CTC (≤ 0.3 s) | With CTC (≤ 0.3 s) | Median gap with CTC |
|---|---|---|---|
| Al-Minshawi — Al-A'la | 50 % | 100 % | 0.09 s |
| Ash-Shuraim — Al-Mulk | 61 % | 100 % | 0.05 s |

Speed: about 2.5 times faster than real time without CTC; CTC (4-bit model, ~0.7 s of computing per second of audio) only runs on a ±4 s window around each boundary without a clear pause (free-edge alignment on a slightly wider text), and only goes over the whole chunk again if that window doesn't give a sure result. Fine alignment of Al-Mulk: 164 s → 43 s (full analysis 165 s → 45 s excluding cached transcription), same accuracy; test without pauses (minimum pause 3 s): Al-Mulk 141 s → 97 s, An-Naba' 204 s → 174 s, Al-A'la unchanged (boundaries too close: the windows cover the chunk). Measured on a Ryzen 5 3500U: the integrated GPU (DirectML) is 4 times slower than the CPU for Whisper and doesn't run the CTC model; batching or running in parallel brings almost nothing (×1.14). The CPU is the limit.

## Structure

| Path | Role |
|---|---|
| `electron/main.ts` | Desktop app: window, dialogs, IPC, `media://` protocol for playback |
| `electron/server.ts` | Browser version: local server (interface, engine calls, file upload, live progress) |
| `electron/backend.ts` | Shared by both: compute worker, engine calls, audio file reading by ranges |
| `electron/preload.ts` | `window.splitter` API exposed to the interface (desktop) |
| `src/app/services/web-api.ts` | The same API in the browser, connected to the local server |
| `electron/worker.ts` | Compute worker: analysis, words, verification (queue, models kept in memory) |
| `electron/exporter.ts` | Verse export, file names, basmala, timing files |
| `electron/pipeline/audio.ts` | ffmpeg, energy, pauses, chunks, cutting |
| `electron/pipeline/models.ts` | Bundled models: local loading without network, otherwise download |
| `electron/pipeline/noor.ts` | Small CTC model: spectrogram, letter probabilities every 20 ms |
| `electron/pipeline/fast.ts` | Fast analysis (Hafs): recited passages, Viterbi over the text, boundaries, wav2vec2 check of doubtful starts |
| `electron/pipeline/asr.ts` | Tarteel Whisper models (transformers.js + onnxruntime-node) |
| `electron/pipeline/align.ts` | Heard text ↔ Quran alignment, boundary placement |
| `electron/pipeline/ctc.ts` | CTC forced alignment (per-letter Viterbi) for boundaries without a pause |
| `electron/pipeline/words.ts` | Timestamp of each word (CTC per verse) |
| `electron/pipeline/fix.ts` | Automatic correction of flagged boundaries |
| `electron/pipeline/verify.ts` | Verification of exported files (re-transcription + comparison) |
| `electron/pipeline/quran.ts` | Normalized Quran text |
| `electron/cli.ts`, `electron/eval.ts` | Tools: command-line analysis, accuracy measurement |
| `electron/tests/` | `node:test` tests: synthetic alignment, export, accuracy |
| `shared/types.ts` | Types shared by engine and interface |
| `src/app/services/splitter.service.ts` | Interface state: files, settings, saved session, undo / redo |
| `src/app/services/i18n.service.ts` | Interface texts in French, Arabic, English |
| `src/app/home/` | Main screen |
| `src/app/components/waveform/` | Interactive waveform |

App data: `%APPDATA%\quran-ayah-timing` (Windows), `~/Library/Application Support/quran-ayah-timing` (macOS), `~/.config/quran-ayah-timing` (Linux) — automatically taken over from the old `quran-verse-splitter` folder if it exists — cached models, transcription and CTC caches (400 MB at most), session (`session.json` for desktop, `session-web.json` for the browser), files uploaded from the browser (`uploads/`).

## Contributing

Bug reports and suggestions are welcome (*Issues* tab). Before contributing: `npm run lint` for style, `npm run test:pipeline` for the engine. For the accuracy tests, put your own recordings in `electron/tests/audio/` (not versioned).

## License

Code: [MIT](LICENSE) © 2026 Abdoulaye Fall. AI models and texts: see [AI models and data](#ai-models-and-data).
