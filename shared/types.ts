/** Types partagés entre Electron (main, worker) et l'interface Angular. */

/** Modèles de reconnaissance (Whisper affinés sur le Coran par Tarteel, version ONNX) */
export type AsrModel = 'base' | 'tiny';

/** Lecture (riwaya) du texte de référence ; numérotation des versets de Hafs dans tous les cas */
export type Riwaya = 'hafs' | 'warsh' | 'qaloon';

export interface AnalyzeOptions {
  model: AsrModel;
  /** 0 = détection automatique de la sourate */
  surah: number;
  /** Verset de départ si la sourate est imposée (1 par défaut) */
  startAyah: number;
  /** Pause minimale (s) prise comme coupure possible */
  minPause: number;
  /** Affiner les frontières sans pause nette par alignement forcé (modèle CTC coranique) */
  ctc: boolean;
  /** Calculer le minutage de chaque mot après l'analyse (karaoké, export par mot) */
  words: boolean;
  riwaya: Riwaya;
  /**
   * Moteur : « auto » = analyse rapide (modèle de Noor + alignement sur le texte, lecture Hafs), avec repli
   * sur la transcription Whisper si elle échoue ; « whisper » = transcription Whisper seulement
   */
  engine?: 'auto' | 'whisper';
}

/** Un verset repéré dans un fichier audio (ayah 0 = basmala) */
export interface VerseSegment {
  surah: number;
  ayah: number;
  start: number;
  end: number;
  /** Part des mots du verset reconnus (0-1) */
  confidence: number;
  /**
   * Comment la coupure de début a été placée : pause entre deux morceaux, alignement forcé CTC
   * (frontière sans pause nette), ou estimation (CTC indisponible ou peu sûr)
   */
  method?: 'pause' | 'ctc' | 'estimate';
  /** Coupure de début à vérifier à l'oreille (les deux méthodes ne sont pas d'accord) */
  check?: boolean;
  /** Segment ajouté à la main (verset manquant placé, ou verset coupé en deux) */
  manual?: boolean;
  /** Ce que le modèle a entendu sur les morceaux de ce verset */
  heard: string;
  /** Minutage de chaque mot (alignement forcé CTC), calculé après l'analyse */
  words?: WordTiming[];
}

export interface WordTiming {
  /** Mot voyellé, tel qu'affiché */
  w: string;
  start: number;
  end: number;
}

/** Résultat de la vérification d'un fichier exporté (retranscrit par Tarteel) */
export interface VerifyItem {
  surah: number;
  ayah: number;
  file: string;
  /** ok : verset entier et seul · warn : un mot douteux au bord · error : verset coupé ou débordant */
  status: 'ok' | 'warn' | 'error';
  detail: string;
  /** Constats structurés (pour l'affichage traduit) : k = code, n = nombre de mots */
  issues: VerifyIssue[];
  heard: string;
}

export type VerifyIssueKind = 'whole' | 'unclear' | 'startCut' | 'startPrev' | 'endCut' | 'endNext' | 'silent' | 'mismatch' | 'unknown' | 'unreadable';
export interface VerifyIssue {
  k: VerifyIssueKind;
  n?: number;
}

export interface VerifyRequest {
  id: string;
  files: { file: string; surah: number; ayah: number; withBasmala: boolean }[];
  model: AsrModel;
  riwaya: Riwaya;
}

export interface WordsRequest {
  id: string;
  path: string;
  verses: VerseSegment[];
  riwaya: Riwaya;
}

/**
 * Correction automatique d'un verset signalé par la vérification : alignement forcé du texte des
 * versets voisins sur l'audio qui les couvre, pour replacer ses deux coupures
 */
export interface FixRequest {
  id: string;
  path: string;
  /** Tous les versets du fichier (pour connaître les voisins) */
  verses: VerseSegment[];
  /** Versets à corriger : clés « sourate:verset » */
  targets: string[];
  riwaya: Riwaya;
}

export interface FixResult {
  verses: VerseSegment[];
  /** Clés des versets dont une coupure a bougé */
  changed: string[];
  /** Clés des versets que l'alignement n'a pas su replacer */
  failed: string[];
}

/** Vidéo d'un verset : images (une par mot surligné) rendues par l'interface, assemblées par ffmpeg */
export interface VideoRequest {
  id: string;
  path: string;
  verse: VerseSegment;
  /** Images PNG (base64, sans en-tête data:) et instant de début de chacune, relatif au verset */
  frames: { png: string; at: number }[];
  out: string;
  /** Même gain que l'export audio (volume égal, -16 LUFS) */
  loudness?: boolean;
}

/** Session enregistrée : fichiers, analyses et retouches, retrouvés au prochain lancement */
export interface SavedSession {
  version: 1;
  selectedId: string | null;
  jobs: unknown[];
}

/** Morceau transcrit (entre deux pauses), utile pour comprendre une erreur */
export interface ChunkInfo {
  start: number;
  end: number;
  text: string;
  /** Mots du Coran reconnus : [sourate, verset, mot] du premier et du dernier, ou null si hors Coran */
  from: [number, number, number] | null;
  to: [number, number, number] | null;
  cost: number;
}

export interface AnalysisResult {
  duration: number;
  /** Enveloppe du signal (0-1), pour dessiner la forme d'onde */
  peaks: number[];
  verses: VerseSegment[];
  chunks: ChunkInfo[];
  riwaya?: Riwaya;
  /** Transcription reprise du cache (fichier déjà analysé) */
  cached?: boolean;
}

export type BasmalaMode = 'separate' | 'withFirst' | 'drop';
export type OutputFormat = 'mp3' | 'm4a' | 'wav' | 'ogg';
export type TimingFormat = 'json' | 'csv' | 'lrc' | 'audacity';
/** Unité des fichiers audio exportés : un fichier par verset, ou un fichier par mot */
export type ExportUnit = 'verse' | 'word';

export interface ExportOptions {
  outDir: string;
  format: OutputFormat;
  /** Débit pour mp3/m4a/ogg, en kb/s */
  bitrate: number;
  /** Modèle de nom : {sss} {aaa} {s} {a} {name} {file} */
  pattern: string;
  /** Un sous-dossier par fichier source */
  subfolder: boolean;
  basmala: BasmalaMode;
  /** Fondu d'entrée / sortie (ms) pour éviter les clics */
  fadeMs: number;
  /** Découper l'audio (sinon seuls les minutages sont écrits) */
  audio: boolean;
  /** Fichiers de minutage à écrire à côté des versets */
  timings: TimingFormat[];
  /** Retranscrire chaque fichier exporté pour vérifier qu'il contient son verset, entier et seul */
  verify: boolean;
  /** Replacer automatiquement les coupures des versets signalés, puis réexporter et revérifier */
  autoFix: boolean;
  unit: ExportUnit;
  /** Écrire aussi une vidéo par verset (texte surligné mot à mot) */
  video: boolean;
  /** Volume égal : tout le fichier source amené à -16 LUFS (même gain pour chaque verset), crête ≤ -1 dBTP */
  loudness: boolean;
  /** Resserrer les silences du début et de la fin de chaque verset (0,1 s gardée avant la voix, 0,25 s après) */
  trim: boolean;
}

export interface ExportRequest {
  id: string;
  path: string;
  verses: VerseSegment[];
  options: ExportOptions;
  /** Réexport partiel (après correction) : seuls ces versets sont redécoupés ; les minutages sont réécrits en entier */
  only?: string[];
}

export interface ExportResult {
  /** Fichiers audio écrits (par verset), avec le verset qu'ils contiennent */
  files: { file: string; surah: number; ayah: number; withBasmala: boolean }[];
  /** Fichiers audio par mot (export « mot par mot ») */
  wordFiles: number;
  /** Nom de base (sans extension) de chaque verset exporté : clé « sourate:verset » */
  bases: Record<string, string>;
  /** Fichiers de minutage écrits */
  timingFiles: string[];
  dir: string;
}

export interface JobProgress {
  id: string;
  /** decode | pauses | model | asr | align | export */
  stage: string;
  /** 0-1 */
  progress: number;
  /** Texte de secours (français) ; l'interface compose sa phrase à partir des champs suivants */
  message?: string;
  /** Avancement : [fait, total] */
  count?: [number, number];
  /** Temps restant estimé (s) */
  eta?: number;
  /** Téléchargement d'un modèle en cours (0-1) */
  download?: number;
}

export interface ProgressExtra {
  count?: [number, number];
  eta?: number;
  download?: number;
}

export interface SurahMeta {
  n: number;
  name: string;
  en: string;
  ayahs: number;
}

export interface ModelStatus {
  model: AsrModel;
  downloaded: boolean;
}

/** API exposée à l'interface par le preload (window.splitter) */
export interface SplitterApi {
  pickFiles(): Promise<string[]>;
  pickFolder(): Promise<string | null>;
  /** Choisir un dossier de récitations : fichiers audio qu'il contient (sous-dossiers compris) */
  pickAudioFolder(): Promise<string[]>;
  pathForFile(file: File): string;
  mediaUrl(path: string): string;
  quranMeta(): Promise<SurahMeta[]>;
  verseText(surah: number, ayah: number, riwaya: Riwaya): Promise<string>;
  analyze(id: string, path: string, options: AnalyzeOptions): Promise<AnalysisResult>;
  cancel(id: string): Promise<void>;
  exportVerses(request: ExportRequest): Promise<ExportResult>;
  verify(request: VerifyRequest): Promise<VerifyItem[]>;
  computeWords(request: WordsRequest): Promise<VerseSegment[]>;
  fix(request: FixRequest): Promise<FixResult>;
  renderVideo(request: VideoRequest): Promise<string>;
  saveSession(session: SavedSession): Promise<void>;
  loadSession(): Promise<SavedSession | null>;
  fileExists(path: string): Promise<boolean>;
  openPath(path: string): Promise<void>;
  modelStatus(): Promise<ModelStatus[]>;
  defaultOutDir(): Promise<string>;
  onProgress(callback: (progress: JobProgress) => void): () => void;
}
