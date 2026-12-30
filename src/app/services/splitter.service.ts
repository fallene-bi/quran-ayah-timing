import { Injectable, NgZone, computed, effect, inject, signal } from '@angular/core';
import type {
  AnalysisResult,
  AnalyzeOptions,
  ExportOptions,
  ExportResult,
  JobProgress,
  Riwaya,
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
  /** Versets dont les coupures ont été replacées automatiquement après vérification */
  fixed?: string[];
  /** Versets marqués absents de l'enregistrement (« sourate:verset ») : ne sont plus signalés comme manquants */
  absent?: string[];
  wordFiles?: number;
}

/** Problèmes de coupure que la correction automatique sait traiter */
const FIXABLE = new Set(['startCut', 'startPrev', 'endCut', 'endNext']);

export interface Settings {
  analyze: AnalyzeOptions;
  export: ExportOptions;
}

const STORAGE_KEY = 'qvs.settings';

const DEFAULTS: Settings = {
  analyze: { model: 'base', surah: 0, startAyah: 1, minPause: 0.3, ctc: true, words: true, riwaya: 'hafs' },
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
    autoFix: true,
    loudness: true,
    trim: true,
    unit: 'verse',
  },
};

const AUDIO_EXT =
  /\.(mp3|mpeg|mpga|mp2|wav|m4a|m4b|aac|ogg|oga|opus|flac|wma|aif|aiff|caf|webm|weba|mp4|mkv|mka|amr|3gp)$/i;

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
  /** Traitement automatique de toute la liste en cours */
  readonly batch = signal<{ done: number; total: number; current: string } | null>(null);
  private stopBatch = false;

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
      // Seules la lecture (riwaya) et les options d'export visibles restent réglables : le reste
      // reprend toujours la valeur la plus sûre, même si une ancienne version l'avait changé.
      const fixedAnalyze = {
        model: DEFAULTS.analyze.model,
        surah: 0,
        startAyah: 1,
        minPause: DEFAULTS.analyze.minPause,
        ctc: true,
        words: true,
      };
      const ex = { ...DEFAULTS.export, ...saved.export };
      const timings = ex.timings.includes('json') ? (['json'] as const) : [];
      return {
        analyze: { ...DEFAULTS.analyze, ...saved.analyze, ...fixedAnalyze },
        export: { ...ex, audio: true, fadeMs: DEFAULTS.export.fadeMs, autoFix: ex.verify, timings: [...timings] },
      };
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
          j.status === 'queued' || j.status === 'analyzing'
            ? j.result
              ? 'ready'
              : 'idle'
            : j.status === 'exporting'
              ? 'ready'
              : j.status;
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

  /** Lecture d'un fichier : celle de son analyse, sinon celle des réglages */
  riwayaOf(job?: FileJob | null): Riwaya {
    return job?.result?.riwaya ?? this.settings().analyze.riwaya;
  }

  /** Texte arabe d'un verset (chargé à la demande, mis en cache), dans la lecture demandée */
  verseText(surah: number, ayah: number, riwaya: Riwaya = 'hafs'): string {
    const key = `${riwaya}:${surah}:${ayah}`;
    const t = this.texts.get(key);
    if (t !== undefined) return t;
    this.texts.set(key, '');
    void this.api?.verseText(surah, ayah, riwaya).then((text) => {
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
      .map((p) => ({
        id: crypto.randomUUID(),
        path: p,
        name: p.split(/[\\/]/).pop() ?? p,
        status: 'idle',
        progress: idle(),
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

  /** Ajoute toutes les récitations d'un dossier (sous-dossiers compris) */
  async pickFolder() {
    const paths = (await this.api?.pickAudioFolder()) ?? [];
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
    const progress: Progress = {
      stage: p.stage,
      value: p.progress,
      count: p.count,
      eta: p.eta,
      download: p.download,
      message: p.message,
    };
    if (p.stage === 'words') return this.patch(p.id, { words: progress });
    if (p.stage === 'verify' || p.stage === 'fix') return this.patch(p.id, { verifying: progress });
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
    this.patch(p.id, {
      status: p.stage === 'queued' ? 'queued' : 'analyzing',
      progress: { ...progress, value: a + (b - a) * p.progress },
    });
  }

  private errorText(e: unknown): string {
    return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  }

  /** Le fichier est-il toujours à sa place ? Met à jour l'indicateur « introuvable » */
  async checkFile(id: string): Promise<boolean> {
    const job = this.get(id);
    if (!job || !this.api) return false;
    const ok = await this.api.fileExists(job.path).catch(() => true);
    if (!ok !== !!job.missing) this.patch(id, { missing: !ok || undefined });
    return ok;
  }

  private isMissingError(message: string) {
    return /ENOENT|no such file/i.test(message);
  }

  async analyze(id: string, override?: Partial<AnalyzeOptions>) {
    const job = this.get(id);
    if (!job || !this.api) return;
    if (!(await this.checkFile(id))) return;
    this.patch(id, {
      status: 'queued',
      progress: { stage: 'queued', value: 0 },
      error: undefined,
      verify: undefined,
      fixed: undefined,
    });
    try {
      const options = { ...this.settings().analyze, ...override };
      const result = await this.api.analyze(id, job.path, options);
      // Rien du Coran reconnu : une erreur claire plutôt qu'une liste vide
      if (!result.verses.length) {
        this.patch(id, { status: 'error', progress: idle(), result: undefined, verses: [], error: 'NO_RECITATION' });
        return;
      }
      this.past.delete(id);
      this.future.delete(id);
      this.historyVersion.update((v) => v + 1);
      this.patch(id, {
        status: 'ready',
        progress: { stage: 'done', value: 1 },
        result,
        verses: result.verses.map((v) => ({ ...v })),
      });
      if (options.words && result.verses.length) void this.computeWords(id);
    } catch (e) {
      const message = this.errorText(e);
      const cancelled = message === 'Annulé';
      this.patch(id, {
        status: cancelled ? (job.result ? 'ready' : 'idle') : 'error',
        progress: idle(),
        error: cancelled ? undefined : message,
        missing: this.isMissingError(message) || undefined,
      });
    }
  }

  analyzeAll() {
    for (const j of this.jobs())
      if ((j.status === 'idle' || j.status === 'error') && !j.missing) void this.analyze(j.id);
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
      const done = await this.api.computeWords({ id, path: job.path, verses: todo, riwaya: this.riwayaOf(job) });
      const key = (v: VerseSegment) => `${v.surah}:${v.ayah}:${v.start}:${v.end}`;
      const byKey = new Map(done.map((v) => [key(v), v.words]));
      this.patch(id, (j) => ({
        words: undefined,
        verses: j.verses.map((v) => (v.words || !byKey.get(key(v)) ? v : { ...v, words: byKey.get(key(v)) })),
      }));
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
    this.patch(id, {
      verses: verses.map((v) => (v.words && moved(v) ? { ...v, words: undefined } : v)),
      verify: undefined,
      fixed: undefined,
    });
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

  /** Marque des versets absents de l'enregistrement (ou retire la marque) */
  setAbsent(id: string, keys: string[], on: boolean) {
    const job = this.get(id);
    if (!job) return;
    const set = new Set(job.absent ?? []);
    for (const k of keys) {
      if (on) set.add(k);
      else set.delete(k);
    }
    this.patch(id, { absent: set.size ? [...set] : undefined });
  }

  resetVerses(id: string) {
    const job = this.get(id);
    if (job?.result)
      this.setVerses(
        id,
        job.result.verses.map((v) => ({ ...v })),
      );
  }

  // ——— Export et vérification ———

  /** Exporte un fichier ; renvoie le message d'erreur en cas d'échec (le découpage reste intact) */
  async exportJob(id: string): Promise<string | undefined> {
    const job = this.get(id);
    if (!job || !this.api || !job.verses.length) return;
    if (!(await this.checkFile(id))) return 'ENOENT';
    let options = this.settings().export;
    if (!options.outDir) {
      const dir = await this.api.pickFolder();
      if (!dir) return;
      this.updateExport({ outDir: dir });
      options = this.settings().export;
    }
    // Le minutage des mots est nécessaire pour l'export mot par mot, utile aux minutages
    const needWords = options.unit === 'word' || (options.timings.length && this.settings().analyze.words);
    if (needWords && job.verses.some((v) => !v.words)) {
      await this.waitWords(id);
      await this.computeWords(id);
    }
    const verses = this.get(id)!.verses;
    this.patch(id, {
      status: 'exporting',
      progress: { stage: 'export', value: 0 },
      verify: undefined,
      fixed: undefined,
    });
    try {
      const r = await this.api.exportVerses({ id, path: job.path, verses, options });
      this.patch(id, {
        status: 'exported',
        progress: { stage: 'done', value: 1 },
        exportDir: r.dir,
        exportCount: r.files.length,
        wordFiles: r.wordFiles,
        timingFiles: r.timingFiles,
      });
      if (options.verify && options.audio && options.unit === 'verse' && r.files.length) await this.verifyAndFix(id, r);
    } catch (e) {
      const message = this.errorText(e);
      if (message === 'Annulé') {
        this.patch(id, { status: 'ready', progress: idle(), verifying: undefined });
        return;
      }
      this.patch(id, {
        status: 'ready',
        progress: idle(),
        verifying: undefined,
        missing: this.isMissingError(message) || undefined,
      });
      return message;
    }
    return;
  }

  /** Attend la fin d'un minutage des mots déjà lancé (après l'analyse) */
  private async waitWords(id: string) {
    while (this.get(id)?.words) await new Promise((r) => setTimeout(r, 300));
  }

  private key(x: { surah: number; ayah: number }) {
    return `${x.surah}:${x.ayah}`;
  }

  /**
   * Vérifie les fichiers exportés ; si la correction automatique est active, replace les coupures des
   * versets signalés, réexporte seulement ceux qui ont bougé et les revérifie (deux tours au plus).
   */
  private async verifyAndFix(id: string, exported: ExportResult) {
    const api = this.api!;
    const model = this.settings().analyze.model;
    const riwaya = this.riwayaOf(this.get(id));
    const options = this.settings().export;
    this.patch(id, { verifying: { stage: 'verify', value: 0 } });
    try {
      let results = await api.verify({ id, files: exported.files, model, riwaya });
      const fixed = new Set<string>();
      for (let round = 0; round < 2 && options.autoFix; round++) {
        const targets = results
          .filter((x) => x.status === 'error' && x.issues?.some((i) => FIXABLE.has(i.k)))
          .map((x) => this.key(x));
        if (!targets.length) break;
        const job = this.get(id)!;
        this.patch(id, { verifying: { stage: 'fix', value: 0 } });
        const fix = await api.fix({ id, path: job.path, verses: job.verses, targets, riwaya });
        if (!fix.changed.length) break;
        this.setVerses(id, fix.verses);
        if (this.settings().analyze.words) await this.computeWords(id);
        const again = await api.exportVerses({
          id,
          path: job.path,
          verses: this.get(id)!.verses,
          options,
          only: fix.changed,
        });
        this.patch(id, { verifying: { stage: 'verify', value: 0 } });
        const recheck = await api.verify({ id, files: again.files, model, riwaya });
        const byKey = new Map(recheck.map((x) => [this.key(x), x]));
        results = results.map((x) => byKey.get(this.key(x)) ?? x);
        targets.forEach((k) => byKey.get(k)?.status === 'ok' && fixed.add(k));
        fix.changed.forEach((k) => byKey.get(k) && fixed.add(k));
      }
      this.patch(id, { verifying: undefined, verify: results, fixed: fixed.size ? [...fixed] : undefined });
    } catch (e) {
      this.patch(id, { verifying: undefined });
      if (this.errorText(e) !== 'Annulé') throw e;
    }
  }

  async exportAll() {
    for (const j of this.jobs()) if (j.status === 'ready' || j.status === 'exported') await this.exportJob(j.id);
  }

  /**
   * Traitement automatique de la liste : analyse ce qui ne l'est pas, puis exporte, vérifie et corrige
   * chaque fichier, l'un après l'autre. Le rapport final liste ce qui reste à écouter.
   */
  async processAll() {
    const ids = this.jobs()
      .filter((j) => !j.missing)
      .map((j) => j.id);
    if (!ids.length) return;
    this.stopBatch = false;
    let done = 0;
    for (const id of ids) {
      if (this.stopBatch) break;
      const j = this.get(id);
      if (!j) continue;
      this.batch.set({ done, total: ids.length, current: j.name });
      this.selectedId.set(id);
      if (!j.result || j.status === 'error') await this.analyze(id);
      if (this.stopBatch) break;
      const after = this.get(id);
      if (after?.result && after.verses.length) await this.exportJob(id);
      done++;
    }
    this.batch.set(null);
  }

  stopProcessing() {
    this.stopBatch = true;
    const j = this.selected();
    if (j) this.cancel(j.id);
  }
}
