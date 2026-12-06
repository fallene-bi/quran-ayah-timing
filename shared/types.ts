/** Types partagés entre Electron (main, worker) et l'interface Angular. */

/** Modèles de reconnaissance (Whisper affinés sur le Coran par Tarteel, version ONNX) */
export type AsrModel = 'base' | 'tiny';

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
  /** Ce que le modèle a entendu sur les morceaux de ce verset */
  heard: string;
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
}

export type BasmalaMode = 'separate' | 'withFirst' | 'drop';
export type OutputFormat = 'mp3' | 'm4a' | 'wav' | 'ogg';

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
}

export interface ExportRequest {
  id: string;
  path: string;
  verses: VerseSegment[];
  options: ExportOptions;
}

export interface ExportResult {
  files: string[];
  dir: string;
}

export interface JobProgress {
  id: string;
  /** decode | pauses | model | asr | align | export */
  stage: string;
  /** 0-1 */
  progress: number;
  message?: string;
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
  pathForFile(file: File): string;
  mediaUrl(path: string): string;
  quranMeta(): Promise<SurahMeta[]>;
  verseText(surah: number, ayah: number): Promise<string>;
  analyze(id: string, path: string, options: AnalyzeOptions): Promise<AnalysisResult>;
  cancel(id: string): Promise<void>;
  exportVerses(request: ExportRequest): Promise<ExportResult>;
  openPath(path: string): Promise<void>;
  modelStatus(): Promise<ModelStatus[]>;
  defaultOutDir(): Promise<string>;
  onProgress(callback: (progress: JobProgress) => void): () => void;
}
