import { Injectable, NgZone, computed, effect, inject, signal } from '@angular/core';
import type {
  AnalysisResult,
  AnalyzeOptions,
  ExportOptions,
  JobProgress,
  SavedSession,
  SplitterApi,
  SurahMeta,
  VerifyItem,
  VerseSegment,
} from '../../../shared/types';

declare global {
  interface Window {
    splitter?: SplitterApi;
  }
}

export type JobStatus = 'idle' | 'queued' | 'analyzing' | 'ready' | 'exporting' | 'exported' | 'error';

/** Avancement affiché : l'interface compose la phrase (dans la langue choisie) à partir de ces champs */
export interface Progress {
  stage: string;
  value: number;
  count?: [number, number];
  eta?: number;
  download?: number;
  message?: string;
}

export interface FileJob {
  id: string;
  path: string;
  name: string;
  status: JobStatus;
  progress: Progress;
  result?: AnalysisResult;
  /** Copie modifiable des versets trouvés */
  verses: VerseSegment[];
  error?: string;
  /** Le fichier source n'existe plus (session restaurée) */
  missing?: boolean;
  exportDir?: string;
  exportCount?: number;
  timingFiles?: string[];
  /** Minutage des mots : calcul en cours (avancement) */
  words?: Progress;
  /** Vérification des fichiers exportés : en cours (avancement) ou terminée (résultats) */
  verifying?: Progress;
  verify?: VerifyItem[];
}

export interface Settings {
  analyze: AnalyzeOptions;
  export: ExportOptions;
}

const STORAGE_KEY = 'qvs.settings';

const DEFAULTS: Settings = {
  analyze: { model: 'base', surah: 0, startAyah: 1, minPause: 0.3, ctc: true, words: true },
  export: {
    outDir: '',
    format: 'mp3',
    bitrate: 128,
    pattern: '{sss}{aaa}',
    subfolder: true,
    basmala: 'separate',
    fadeMs: 15,
    audio: true,
    timings: ['json'],
    verify: true,
  },
};

const AUDIO_EXT = /\.(mp3|mpeg|mpga|mp2|wav|m4a|m4b|aac|ogg|oga|opus|flac|wma|aif|aiff|caf|webm|weba|mp4|mkv|mka|amr|3gp)$/i;

/** Retouches regroupées : plusieurs changements rapprochés (glisser une coupure) = une seule étape */
const HISTORY_GROUP_MS = 600;
const HISTORY_MAX = 200;

const idle = (): Progress => ({ stage: 'idle', value: 0 });

/** État de l'application : fichiers, analyses, réglages et session (enregistrés), appels à Electron */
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
  readonly restored = signal(false);

  private texts = new Map<string, string>();
  readonly textVersion = signal(0);

  /** Historique des retouches, par fichier (non enregistré entre deux lancements) */
  private past = new Map<string, VerseSegment[][]>();
  private future = new Map<string, VerseSegment[][]>();
  private lastEdit = new Map<string, number>();
  readonly historyVersion = signal(0);

  constructor() {
    if (!this.api) return;
    void this.api.quranMeta().then((m) => this.surahs.set(m));
    if (!this.settings().export.outDir) {
      void this.api.defaultOutDir().then((dir) => this.updateExport({ outDir: dir }));
    }
    this.api.onProgress((p) => this.zone.run(() => this.onProgress(p)));
    void this.restore();
    // Enregistrement de la session (fichiers, analyses, retouches), une seconde après le dernier changement
    let timer: ReturnType<typeof setTimeout> | undefined;
    effect(() => {
      const jobs = this.jobs();
      const selectedId = this.selectedId();
      if (!this.restored()) return;
      clearTimeout(timer);
      timer = setTimeout(() => void this.api!.saveSession(this.serialize(jobs, selectedId)), 1000);
    });
  }

  // ——— Réglages ———

  private loadSettings(): Settings {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Settings>;
      return { analyze: { ...DEFAULTS.analyze, ...saved.analyze }, export: { ...DEFAULTS.export, ...saved.export } };
    } catch {
      return structuredClone(DEFAULTS);
    }
  }

  private saveSettings(s: Settings) {
    this.settings.set(s);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  }

  updateAnalyze(patch: Partial<AnalyzeOptions>) {
    this.saveSettings({ ...this.settings(), analyze: { ...this.settings().analyze, ...patch } });
  }

  updateExport(patch: Partial<ExportOptions>) {
    this.saveSettings({ ...this.settings(), export: { ...this.settings().export, ...patch } });
  }

  // ——— Session ———

  private serialize(jobs: FileJob[], selectedId: string | null): SavedSession {
    return {
      version: 1,
      selectedId,
      jobs: jobs.map((j) => {
        // Un calcul en cours ne survit pas à la fermeture : le fichier redevient « à analyser » / « prêt »
        const status: JobStatus =
          j.status === 'queued' || j.status === 'analyzing' ? (j.result ? 'ready' : 'idle') : j.status === 'exporting' ? 'ready' : j.status;
        return { ...j, status, progress: idle(), words: undefined, verifying: undefined };
      }),
    };
  }

  private async restore() {
    try {
      const saved = await this.api!.loadSession();
      if (saved?.version === 1 && Array.isArray(saved.jobs)) {
        const jobs = saved.jobs as FileJob[];
        const exists = await Promise.all(jobs.map((j) => this.api!.fileExists(j.path)));
        this.jobs.set(jobs.map((j, k) => ({ ...j, missing: !exists[k] || undefined })));
        this.selectedId.set(jobs.some((j) => j.id === saved.selectedId) ? saved.selectedId : (jobs[0]?.id ?? null));
      }
    } finally {
      this.restored.set(true);
    }
  }

  // ——— Textes du Coran ———

  surahName(n: number): string {
    const s = this.surahs()[n - 1];
    return s ? s.en : String(n);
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

  // ——— Fichiers ———

  private patch(id: string, p: Partial<FileJob> | ((j: FileJob) => Partial<FileJob>)) {
    this.jobs.update((list) => list.map((j) => (j.id === id ? { ...j, ...(typeof p === 'function' ? p(j) : p) } : j)));
  }

  private get(id: string) {
    return this.jobs().find((j) => j.id === id);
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
      .map((p) => ({ id: crypto.randomUUID(), path: p, name: p.split(/[\\/]/).pop() ?? p, status: 'idle', progress: idle(), verses: [] }));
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
    void this.api?.cancel(id);
    this.jobs.update((list) => list.filter((j) => j.id !== id));
    this.past.delete(id);
    this.future.delete(id);
    if (this.selectedId() === id) this.selectedId.set(this.jobs()[0]?.id ?? null);
  }

  private onProgress(p: JobProgress) {
    const progress: Progress = { stage: p.stage, value: p.progress, count: p.count, eta: p.eta, download: p.download, message: p.message };
    if (p.stage === 'words') return this.patch(p.id, { words: progress });
    if (p.stage === 'verify') return this.patch(p.id, { verifying: progress });
    if (p.stage === 'export') return this.patch(p.id, { progress });
    // Analyse : la transcription domine, la barre lui donne l'essentiel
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
    this.patch(p.id, { status: p.stage === 'queued' ? 'queued' : 'analyzing', progress: { ...progress, value: a + (b - a) * p.progress } });
  }

  private errorText(e: unknown): string {
    return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  }

  async analyze(id: string, override?: Partial<AnalyzeOptions>) {
    const job = this.get(id);
    if (!job || !this.api) return;
    this.patch(id, { status: 'queued', progress: { stage: 'queued', value: 0 }, error: undefined, verify: undefined });
    try {
      const options = { ...this.settings().analyze, ...override };
      const result = await this.api.analyze(id, job.path, options);
      this.past.delete(id);
      this.future.delete(id);
      this.historyVersion.update((v) => v + 1);
      this.patch(id, { status: 'ready', progress: { stage: 'done', value: 1 }, result, verses: result.verses.map((v) => ({ ...v })) });
      if (options.words && result.verses.length) void this.computeWords(id);
    } catch (e) {
      const message = this.errorText(e);
      const cancelled = message === 'Annulé';
      this.patch(id, { status: cancelled ? (job.result ? 'ready' : 'idle') : 'error', progress: idle(), error: cancelled ? undefined : message });
    }
  }

  analyzeAll() {
    for (const j of this.jobs()) if ((j.status === 'idle' || j.status === 'error') && !j.missing) void this.analyze(j.id);
  }

  cancel(id: string) {
    void this.api?.cancel(id);
  }

  /**
   * Minutage des mots (CTC) des versets qui n'en ont pas, en arrière-plan. Le résultat n'est gardé
   * que pour les versets dont les coupures n'ont pas bougé entre-temps.
   */
  async computeWords(id: string) {
    const job = this.get(id);
    if (!job || !this.api || job.words) return;
    const todo = job.verses.filter((v) => !v.words);
    if (!todo.length) return;
    this.patch(id, { words: { stage: 'words', value: 0 } });
    try {
      const done = await this.api.computeWords({ id, path: job.path, verses: todo });
      const key = (v: VerseSegment) => `${v.surah}:${v.ayah}:${v.start}:${v.end}`;
      const byKey = new Map(done.map((v) => [key(v), v.words]));
      this.patch(id, (j) => ({ words: undefined, verses: j.verses.map((v) => (v.words || !byKey.get(key(v)) ? v : { ...v, words: byKey.get(key(v)) })) }));
    } catch {
      this.patch(id, { words: undefined });
    }
  }

  // ——— Retouches et historique ———

  /** Remplace les versets du fichier ; l'état précédent rejoint l'historique (Ctrl+Z) */
  setVerses(id: string, verses: VerseSegment[]) {
    const job = this.get(id);
    if (!job) return;
    const now = Date.now();
    if (now - (this.lastEdit.get(id) ?? 0) > HISTORY_GROUP_MS) {
      const past = this.past.get(id) ?? [];
      past.push(job.verses);
      if (past.length > HISTORY_MAX) past.shift();
      this.past.set(id, past);
      this.future.delete(id);
      this.historyVersion.update((v) => v + 1);
    }
    this.lastEdit.set(id, now);
    // Une coupure déplacée rend faux le minutage des mots de ce verset et la vérification
    const moved = (v: VerseSegment) => {
      const old = job.verses.find((o) => o.surah === v.surah && o.ayah === v.ayah);
      return !old || old.start !== v.start || old.end !== v.end;
    };
    this.patch(id, { verses: verses.map((v) => (v.words && moved(v) ? { ...v, words: undefined } : v)), verify: undefined });
  }

  canUndo(id: string) {
    this.historyVersion();
    return !!this.past.get(id)?.length;
  }

  canRedo(id: string) {
    this.historyVersion();
    return !!this.future.get(id)?.length;
  }

  undo(id: string) {
    const past = this.past.get(id);
    const job = this.get(id);
    if (!past?.length || !job) return;
    const future = this.future.get(id) ?? [];
    future.push(job.verses);
    this.future.set(id, future);
    this.patch(id, { verses: past.pop()!, verify: undefined });
    this.lastEdit.set(id, 0);
    this.historyVersion.update((v) => v + 1);
  }

  redo(id: string) {
    const future = this.future.get(id);
    const job = this.get(id);
    if (!future?.length || !job) return;
    const past = this.past.get(id) ?? [];
    past.push(job.verses);
    this.past.set(id, past);
    this.patch(id, { verses: future.pop()!, verify: undefined });
    this.lastEdit.set(id, 0);
    this.historyVersion.update((v) => v + 1);
  }

  resetVerses(id: string) {
    const job = this.get(id);
    if (job?.result) this.setVerses(id, job.result.verses.map((v) => ({ ...v })));
  }

  // ——— Export et vérification ———

  async exportJob(id: string) {
    const job = this.get(id);
    if (!job || !this.api || !job.verses.length) return;
    let options = this.settings().export;
    if (!options.outDir) {
      const dir = await this.api.pickFolder();
      if (!dir) return;
      this.updateExport({ outDir: dir });
      options = this.settings().export;
    }
    // Minutage par mot demandé dans un fichier de minutage : on le calcule d'abord s'il manque
    if (options.timings.length && this.settings().analyze.words && job.verses.some((v) => !v.words)) await this.computeWords(id);
    const verses = this.get(id)!.verses;
    this.patch(id, { status: 'exporting', progress: { stage: 'export', value: 0 }, verify: undefined });
    try {
      const r = await this.api.exportVerses({ id, path: job.path, verses, options });
      this.patch(id, { status: 'exported', progress: { stage: 'done', value: 1 }, exportDir: r.dir, exportCount: r.files.length, timingFiles: r.timingFiles });
      if (options.verify && r.files.length) await this.verify(id, r.files);
    } catch (e) {
      this.patch(id, { status: 'error', progress: idle(), error: this.errorText(e) });
    }
  }

  private async verify(id: string, files: { file: string; surah: number; ayah: number; withBasmala: boolean }[]) {
    this.patch(id, { verifying: { stage: 'verify', value: 0 } });
    try {
      const verify = await this.api!.verify({ id, files, model: this.settings().analyze.model });
      this.patch(id, { verifying: undefined, verify });
    } catch {
      this.patch(id, { verifying: undefined });
    }
  }

  async exportAll() {
    for (const j of this.jobs()) if (j.status === 'ready' || j.status === 'exported') await this.exportJob(j.id);
  }
}
