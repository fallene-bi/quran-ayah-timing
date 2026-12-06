import { Injectable, NgZone, computed, inject, signal } from '@angular/core';
import type {
  AnalysisResult,
  AnalyzeOptions,
  ExportOptions,
  JobProgress,
  SplitterApi,
  SurahMeta,
  VerseSegment,
} from '../../../shared/types';

declare global {
  interface Window {
    splitter?: SplitterApi;
  }
}

export type JobStatus = 'idle' | 'queued' | 'analyzing' | 'ready' | 'exporting' | 'exported' | 'error';

export interface FileJob {
  id: string;
  path: string;
  name: string;
  status: JobStatus;
  progress: number;
  message: string;
  result?: AnalysisResult;
  /** Copie modifiable des versets trouvés */
  verses: VerseSegment[];
  error?: string;
  exportDir?: string;
  exportCount?: number;
}

export interface Settings {
  analyze: AnalyzeOptions;
  export: ExportOptions;
}

const STORAGE_KEY = 'qvs.settings';

const DEFAULTS: Settings = {
  analyze: { model: 'base', surah: 0, startAyah: 1, minPause: 0.3, ctc: true },
  export: {
    outDir: '',
    format: 'mp3',
    bitrate: 128,
    pattern: '{sss}{aaa}',
    subfolder: true,
    basmala: 'separate',
    fadeMs: 15,
  },
};

const AUDIO_EXT = /\.(mp3|mpeg|mpga|mp2|wav|m4a|m4b|aac|ogg|oga|opus|flac|wma|aif|aiff|caf|webm|weba|mp4|mkv|mka|amr|3gp)$/i;

/** État de l'application : fichiers, analyses, réglages (enregistrés), appels à Electron */
@Injectable({ providedIn: 'root' })
export class SplitterService {
  private zone = inject(NgZone);
  readonly api = window.splitter;
  readonly available = !!window.splitter;

  readonly jobs = signal<FileJob[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly selected = computed(() => this.jobs().find((j) => j.id === this.selectedId()) ?? null);
  readonly surahs = signal<SurahMeta[]>([]);
  readonly settings = signal<Settings>(this.loadSettings());
  readonly busy = computed(() => this.jobs().some((j) => j.status === 'queued' || j.status === 'analyzing' || j.status === 'exporting'));

  private texts = new Map<string, string>();
  readonly textVersion = signal(0);

  constructor() {
    if (!this.api) return;
    void this.api.quranMeta().then((m) => this.surahs.set(m));
    if (!this.settings().export.outDir) {
      void this.api.defaultOutDir().then((dir) => this.updateExport({ outDir: dir }));
    }
    this.api.onProgress((p) => this.zone.run(() => this.onProgress(p)));
  }

  private loadSettings(): Settings {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Settings>;
      return { analyze: { ...DEFAULTS.analyze, ...saved.analyze }, export: { ...DEFAULTS.export, ...saved.export } };
    } catch {
      return structuredClone(DEFAULTS);
    }
  }

  private save(s: Settings) {
    this.settings.set(s);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  }

  updateAnalyze(patch: Partial<AnalyzeOptions>) {
    this.save({ ...this.settings(), analyze: { ...this.settings().analyze, ...patch } });
  }

  updateExport(patch: Partial<ExportOptions>) {
    this.save({ ...this.settings(), export: { ...this.settings().export, ...patch } });
  }

  surahName(n: number): string {
    const s = this.surahs()[n - 1];
    return s ? `${s.en}` : `Sourate ${n}`;
  }

  /** Texte arabe d'un verset (chargé à la demande, mis en cache) */
  verseText(surah: number, ayah: number): string {
    const key = `${surah}:${ayah}`;
    const t = this.texts.get(key);
    if (t !== undefined) return t;
    this.texts.set(key, '');
    void this.api?.verseText(surah, ayah).then((text) => {
      this.texts.set(key, text);
      this.textVersion.update((v) => v + 1);
    });
    return '';
  }

  private patch(id: string, p: Partial<FileJob> | ((j: FileJob) => Partial<FileJob>)) {
    this.jobs.update((list) => list.map((j) => (j.id === id ? { ...j, ...(typeof p === 'function' ? p(j) : p) } : j)));
  }

  /**
   * Ajoute des fichiers. `anyExtension` : fichiers choisis dans l'explorateur, acceptés quelle que
   * soit leur extension (ffmpeg dira à l'analyse s'il ne sait pas les lire) ; pour un dépôt, seules
   * les extensions audio connues sont gardées (évite d'ajouter un dossier ou une image par erreur).
   */
  addPaths(paths: string[], anyExtension = false) {
    const known = new Set(this.jobs().map((j) => j.path));
    const added: FileJob[] = paths
      .filter((p) => (anyExtension || AUDIO_EXT.test(p)) && !known.has(p))
      .map((p) => ({
        id: crypto.randomUUID(),
        path: p,
        name: p.split(/[\\/]/).pop() ?? p,
        status: 'idle',
        progress: 0,
        message: 'Prêt à analyser',
        verses: [],
      }));
    if (!added.length) return 0;
    this.jobs.update((list) => [...list, ...added]);
    if (!this.selectedId()) this.selectedId.set(added[0].id);
    return added.length;
  }

  async pickFiles() {
    const paths = (await this.api?.pickFiles()) ?? [];
    return this.addPaths(paths, true);
  }

  remove(id: string) {
    const job = this.jobs().find((j) => j.id === id);
    if (job && (job.status === 'queued' || job.status === 'analyzing')) void this.api?.cancel(id);
    this.jobs.update((list) => list.filter((j) => j.id !== id));
    if (this.selectedId() === id) this.selectedId.set(this.jobs()[0]?.id ?? null);
  }

  private onProgress(p: JobProgress) {
    if (p.stage === 'export') {
      this.patch(p.id, { progress: p.progress, message: p.message ?? '' });
      return;
    }
    // Le téléchargement du modèle et la transcription dominent : la barre leur donne l'essentiel
    const weights: Record<string, [number, number]> = {
      queued: [0, 0],
      decode: [0, 0.03],
      pauses: [0.03, 0.05],
      model: [0.05, 0.1],
      asr: [0.1, 0.85],
      align: [0.85, 0.86],
      ctc: [0.86, 1],
    };
    const [a, b] = weights[p.stage] ?? [0, 1];
    this.patch(p.id, {
      status: p.stage === 'queued' ? 'queued' : 'analyzing',
      progress: a + (b - a) * p.progress,
      message: p.message ?? '',
    });
  }

  async analyze(id: string, override?: Partial<AnalyzeOptions>) {
    const job = this.jobs().find((j) => j.id === id);
    if (!job || !this.api) return;
    this.patch(id, { status: 'queued', progress: 0, message: 'En attente', error: undefined });
    try {
      const result = await this.api.analyze(id, job.path, { ...this.settings().analyze, ...override });
      const found = result.verses;
      const numbered = found.filter((v) => v.ayah > 0);
      const first = numbered[0];
      const last = numbered[numbered.length - 1];
      const basmala = found.length > numbered.length ? ' + basmala' : '';
      this.patch(id, {
        status: 'ready',
        progress: 1,
        result,
        verses: found.map((v) => ({ ...v })),
        message: first
          ? `${this.surahName(first.surah)} ${first.surah}:${first.ayah} → ${last.surah !== first.surah ? this.surahName(last.surah) + ' ' : ''}${last.surah}:${last.ayah}${basmala}`
          : 'Aucun verset reconnu',
      });
    } catch (e) {
      const message = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
      this.patch(id, { status: message === 'Annulé' ? 'idle' : 'error', progress: 0, message: message === 'Annulé' ? 'Annulé' : 'Échec', error: message });
    }
  }

  analyzeAll() {
    for (const j of this.jobs()) if (j.status === 'idle' || j.status === 'error') void this.analyze(j.id);
  }

  cancel(id: string) {
    void this.api?.cancel(id);
  }

  setVerses(id: string, verses: VerseSegment[]) {
    this.patch(id, { verses });
  }

  resetVerses(id: string) {
    this.patch(id, (j) => ({ verses: (j.result?.verses ?? []).map((v) => ({ ...v })) }));
  }

  async exportJob(id: string) {
    const job = this.jobs().find((j) => j.id === id);
    if (!job || !this.api || !job.verses.length) return;
    let options = this.settings().export;
    if (!options.outDir) {
      const dir = await this.api.pickFolder();
      if (!dir) return;
      this.updateExport({ outDir: dir });
      options = this.settings().export;
    }
    this.patch(id, { status: 'exporting', progress: 0, message: 'Export…' });
    try {
      const r = await this.api.exportVerses({ id, path: job.path, verses: job.verses, options });
      this.patch(id, { status: 'exported', progress: 1, exportDir: r.dir, exportCount: r.files.length, message: `${r.files.length} fichiers exportés` });
    } catch (e) {
      this.patch(id, { status: 'error', message: 'Échec de l’export', error: e instanceof Error ? e.message : String(e) });
    }
  }

  async exportAll() {
    for (const j of this.jobs()) if (j.status === 'ready' || j.status === 'exported') await this.exportJob(j.id);
  }
}
