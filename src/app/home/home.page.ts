import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonContent, IonIcon, IonModal, IonProgressBar, IonSpinner, ToastController } from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  playForwardOutline,
  eyeOffOutline,
  addOutline,
  alertCircleOutline,
  checkmarkCircle,
  closeOutline,
  cloudUploadOutline,
  folderOpenOutline,
  musicalNotesOutline,
  pauseOutline,
  playOutline,
  playSkipBackOutline,
  playSkipForwardOutline,
  refreshOutline,
  settingsOutline,
  sparklesOutline,
  stopOutline,
  trashOutline,
  downloadOutline,
  arrowUndoOutline,
  arrowRedoOutline,
  warningOutline,
  shieldCheckmarkOutline,
  locateOutline,
  folderOutline,
  playCircleOutline,
  constructOutline,
  chevronDownOutline,
  ellipsisHorizontal,
  helpCircleOutline,
  checkmarkOutline,
  documentOutline,
  musicalNoteOutline,
  timeOutline,
} from 'ionicons/icons';
import type { ExportUnit, Riwaya, TimingFormat, VerifyItem, VerseSegment, WordTiming } from '../../../shared/types';
import { I18nService, type Key, type Lang } from '../services/i18n.service';
import { WaveformComponent } from '../components/waveform/waveform.component';
import { SplitterService, type FileJob, type Progress } from '../services/splitter.service';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
  imports: [FormsModule, IonContent, IonIcon, IonProgressBar, IonModal, IonSpinner, WaveformComponent],
})
export class HomePage implements OnDestroy {
  readonly s = inject(SplitterService);
  readonly i18n = inject(I18nService);
  readonly t = this.i18n.t;
  readonly langs: { code: Lang; label: string }[] = [
    { code: 'fr', label: 'Français' },
    { code: 'ar', label: 'العربية' },
    { code: 'en', label: 'English' },
  ];
  readonly riwayat: Riwaya[] = ['hafs', 'warsh', 'qaloon'];
  private preview?: HTMLAudioElement;
  protected readonly Math = Math;
  private toast = inject(ToastController);
  private audioRef = viewChild<ElementRef<HTMLAudioElement>>('audio');
  private listRef = viewChild<ElementRef<HTMLElement>>('verseList');

  readonly selectedVerse = signal(-1);
  readonly time = signal(0);
  readonly playing = signal(false);
  readonly dragging = signal(false);
  readonly settingsOpen = signal(false);
  readonly exportOpen = signal(false);
  readonly redoOpen = signal(false);
  /** Menu déroulant ouvert */
  readonly menu = signal<'add' | 'list' | 'file' | 'help' | null>(null);

  /** Raccourcis clavier et souris, tirés des textes « touches : action » de la langue courante */
  readonly shortcuts = computed(() => {
    this.i18n.lang();
    return [this.t('shortcuts.list'), this.t('wave.hint')]
      .join(' · ')
      .split(' · ')
      .map((item) => {
        const k = item.indexOf(':');
        const label = item.slice(k + 1).trim();
        return { keys: item.slice(0, k).trim(), label: label.charAt(0).toLocaleUpperCase() + label.slice(1) };
      })
      .filter((x) => x.keys && x.label);
  });
  readonly anyDialog = computed(() => this.settingsOpen() || this.exportOpen() || this.redoOpen());
  /** Sourate imposée pour réanalyser le fichier choisi (0 = auto) */
  readonly redoSurah = signal(0);
  readonly redoAyah = signal(1);
  private stopAt: number | null = null;
  private raf = 0;

  readonly job = this.s.selected;
  readonly verses = computed(() => this.job()?.verses ?? []);
  readonly mediaUrl = computed(() => {
    const j = this.job();
    return j && this.s.api ? this.s.api.mediaUrl(j.path) : '';
  });

  /** Versets attendus entre le premier et le dernier trouvés, mais absents */
  readonly missing = computed(() => {
    const vs = this.verses();
    const meta = this.s.surahs();
    if (!vs.length || !meta.length) return [] as string[];
    const have = new Set(vs.map((v) => `${v.surah}:${v.ayah}`));
    const absent = new Set(this.job()?.absent ?? []);
    const out: string[] = [];
    const add = (s: number, from: number, to: number) => {
      for (let a = Math.max(1, from); a <= to; a++)
        if (!have.has(`${s}:${a}`) && !absent.has(`${s}:${a}`)) out.push(`${s}:${a}`);
    };
    // Entre deux versets trouvés : le trou dans la même sourate ; d'une sourate à une autre, la fin de
    // l'une et le début de l'autre. Les sourates entières entre les deux (récitation de sourates
    // éloignées, ex. Al-Kawthar puis Al-Ikhlas) ne sont pas réclamées.
    for (let i = 1; i < vs.length; i++) {
      const p = vs[i - 1];
      const v = vs[i];
      if (v.surah === p.surah) add(v.surah, p.ayah + 1, v.ayah - 1);
      else if (v.surah > p.surah) {
        add(p.surah, p.ayah + 1, meta[p.surah - 1]?.ayahs ?? 0);
        add(v.surah, 1, v.ayah - 1);
      }
    }
    return [...new Set(out)];
  });

  /**
   * Passages à écouter, dans l'ordre du fichier : verset signalé par la vérification (non corrigé),
   * coupure de début incertaine, ou verset peu reconnu. `at` : où écouter (autour du début, de la fin, ou tout le verset).
   */
  readonly problems = computed(() => {
    const flagged = new Map(
      (this.job()?.verify ?? []).filter((x) => x.status !== 'ok').map((x) => [`${x.surah}:${x.ayah}`, x]),
    );
    const out: { i: number; at: 'start' | 'end' | 'whole' }[] = [];
    this.verses().forEach((v, i) => {
      const item = flagged.get(`${v.surah}:${v.ayah}`);
      if (item) {
        const k = item.issues.map((x) => x.k);
        const at =
          k.includes('startCut') || k.includes('startPrev')
            ? 'start'
            : k.includes('endCut') || k.includes('endNext')
              ? 'end'
              : 'whole';
        out.push({ i, at });
      } else if (v.check) out.push({ i, at: 'start' });
      else if (v.confidence < 0.5 && !v.manual) out.push({ i, at: 'whole' });
    });
    return out;
  });

  /** Rapport de vérification par verset (« sourate:verset ») */
  private readonly flagged = computed(
    () => new Map((this.job()?.verify ?? []).filter((x) => x.status !== 'ok').map((x) => [`${x.surah}:${x.ayah}`, x])),
  );

  /** Lignes de la liste : en-têtes de sourate, versets, et versets manquants à leur place */
  readonly rows = computed(() => {
    type Row =
      | { kind: 'surah'; surah: number }
      | { kind: 'verse'; v: VerseSegment; i: number }
      | { kind: 'missing'; key: string; surah: number; ayah: number };
    const vs = this.verses();
    const miss = this.missing().map((key) => {
      const [surah, ayah] = key.split(':').map(Number);
      return { key, surah, ayah, k: surah * 1000 + ayah };
    });
    const out: Row[] = [];
    let m = 0;
    let surah = -1;
    const head = (n: number) => {
      if (n !== surah) out.push({ kind: 'surah', surah: (surah = n) });
    };
    vs.forEach((v, i) => {
      while (m < miss.length && miss[m].k < this.order(v)) {
        head(miss[m].surah);
        out.push({ kind: 'missing', key: miss[m].key, surah: miss[m].surah, ayah: miss[m].ayah });
        m++;
      }
      head(v.surah);
      out.push({ kind: 'verse', v, i });
    });
    return out;
  });

  /** État affiché sur la ligne d'un verset (le plus important seulement) */
  rowState(v: VerseSegment): { cls: string; label: string; title: string } | null {
    const item = this.flagged().get(`${v.surah}:${v.ayah}`);
    if (item)
      return {
        cls: item.status === 'error' ? 'danger' : 'warn',
        label: this.t(item.status === 'error' ? 'row.fix' : 'row.listen'),
        title: this.issueText(item),
      };
    if (this.job()?.fixed?.includes(`${v.surah}:${v.ayah}`))
      return { cls: 'ok', label: this.t('verify.fixedBadge'), title: this.t('verify.fixed', { n: 1 }) };
    if (v.check) return { cls: 'warn', label: this.t('verse.check'), title: this.methodLabel(v) };
    if (v.manual) return { cls: 'accent', label: this.t('verse.manual'), title: this.t('verse.manualHelp') };
    if (v.confidence < 0.5)
      return {
        cls: 'warn',
        label: this.t('row.low'),
        title: this.t('verse.recognized', { p: (v.confidence * 100).toFixed(0) }),
      };
    return null;
  }

  /** Sourates du fichier, pour l'en-tête */
  readonly surahsLabel = computed(() =>
    [...new Set(this.verses().map((v) => v.surah))].map((n) => this.s.surahName(n)).join(', '),
  );

  toggleMenu(name: 'add' | 'list' | 'file' | 'help', e: Event) {
    e.stopPropagation();
    this.menu.set(this.menu() === name ? null : name);
  }

  @HostListener('document:click')
  closeMenu() {
    if (this.menu()) this.menu.set(null);
  }

  openRedo() {
    const first = this.verses()[0];
    // Proposé par défaut : la sourate trouvée, à partir de son premier verset trouvé
    this.redoSurah.set(first?.surah ?? 0);
    this.redoAyah.set(Math.max(1, first?.ayah ?? 1));
    this.redoOpen.set(true);
  }

  runRedo() {
    this.redoOpen.set(false);
    this.redo();
  }

  /** Rang (1…n) du passage choisi parmi les passages à écouter, 0 s'il n'en fait pas partie */
  readonly problemRank = computed(() => this.problems().findIndex((p) => p.i === this.selectedVerse()) + 1);

  /** Saute au passage suivant (ou précédent) et l'écoute : 2 s de part et d'autre de la coupure en cause */
  nextProblem(dir: 1 | -1 = 1) {
    const list = this.problems();
    if (!list.length) return;
    const cur = this.selectedVerse();
    const p =
      dir > 0
        ? (list.find((x) => x.i > cur) ?? list[0])
        : ([...list].reverse().find((x) => x.i < cur) ?? list[list.length - 1]);
    const v = this.verses()[p.i];
    const a = this.audio;
    if (p.at === 'whole' || !a) return this.playVerse(p.i);
    this.selectVerse(p.i);
    const edge = p.at === 'start' ? v.start : v.end;
    a.currentTime = Math.max(0, edge - 2);
    this.stopAt = edge + 2;
    void a.play();
  }

  methodLabel(v: VerseSegment): string {
    return (v.method ? this.t(`method.${v.method}` as Key) : '') + (v.check ? this.t('method.check') : '');
  }

  // ——— Karaoké ———

  /** Verset affiché mot à mot : celui qu'on écoute (ou le verset choisi) */
  readonly karaoke = computed(() => this.verses()[this.selectedVerse()] ?? null);

  /** Mot en cours de lecture dans le verset affiché */
  readonly activeWord = computed(() => {
    const v = this.karaoke();
    const t = this.time();
    if (!v?.words || t < v.start || t > v.end + 0.05) return -1;
    let k = -1;
    for (let i = 0; i < v.words.length; i++) if (v.words[i].start <= t + 0.02) k = i;
    return k;
  });

  /** Mots du verset affiché : minutés si possible, sinon texte du Coran découpé */
  karaokeWords(v: VerseSegment): WordTiming[] {
    if (v.words?.length) return v.words;
    return this.text(v)
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => ({ w, start: -1, end: -1 }));
  }

  playWord(w: WordTiming) {
    const a = this.audio;
    if (!a || w.start < 0) return;
    a.currentTime = w.start;
    this.stopAt = w.end;
    void a.play();
  }

  computeWords() {
    const j = this.job();
    if (j) void this.s.computeWords(j.id);
  }

  // ——— Vérification ———

  readonly verifySummary = computed(() => {
    const list = this.job()?.verify ?? [];
    return {
      total: list.length,
      ok: list.filter((x) => x.status === 'ok').length,
      warn: list.filter((x) => x.status === 'warn').length,
      error: list.filter((x) => x.status === 'error').length,
      problems: list.filter((x) => x.status !== 'ok'),
    };
  });

  issueText(item: VerifyItem): string {
    if (!item.issues?.length) return item.detail;
    return item.issues.map((x) => this.t(`issue.${x.k}` as Key, { n: x.n ?? 0 })).join(this.t('list.sep'));
  }

  verifyLabel(item: VerifyItem): string {
    return item.ayah === 0 ? `${item.surah}:${this.t('verse.basmala')}` : `${item.surah}:${item.ayah}`;
  }

  playExported(item: VerifyItem) {
    if (!this.s.api) return;
    this.stop();
    this.preview?.pause();
    this.preview = new Audio(this.s.api.mediaUrl(item.file));
    void this.preview.play();
  }

  gotoVerse(item: VerifyItem) {
    const i = this.verses().findIndex(
      (v) => v.surah === item.surah && (v.ayah === item.ayah || (item.ayah === 1 && v.ayah === 0)),
    );
    if (i >= 0) this.playVerse(i);
  }

  // ——— Textes d'état ———

  progressLabel(p: Progress): string {
    if (p.stage === 'idle') return '';
    const dl = p.download !== undefined && p.download < 1;
    let label: string;
    if (dl && (p.stage === 'model' || p.stage === 'verify'))
      label = this.t('stage.modelDl', { p: Math.round(p.download! * 100) });
    else if (dl && (p.stage === 'ctc' || p.stage === 'words'))
      label = this.t('stage.ctcDl', { p: Math.round(p.download! * 100) });
    else label = this.t(`stage.${p.stage}` as Key);
    if (p.count) label += ` ${p.count[0]}/${p.count[1]}`;
    if (p.eta && p.eta > 3) label += ` · ${this.t('stage.eta', { t: this.i18n.duration(p.eta) })}`;
    return label;
  }

  readonly counts = computed(() => {
    const jobs = this.s.jobs();
    return {
      total: jobs.length,
      todo: jobs.filter((j) => j.status === 'idle' || j.status === 'error').length,
      ready: jobs.filter((j) => j.status === 'ready' || j.status === 'exported').length,
    };
  });

  constructor() {
    addIcons({
      playForwardOutline,
      eyeOffOutline,
      arrowUndoOutline,
      arrowRedoOutline,
      warningOutline,
      shieldCheckmarkOutline,
      locateOutline,
      folderOutline,
      playCircleOutline,
      constructOutline,
      chevronDownOutline,
      addOutline,
      alertCircleOutline,
      checkmarkCircle,
      closeOutline,
      cloudUploadOutline,
      folderOpenOutline,
      musicalNotesOutline,
      pauseOutline,
      playOutline,
      playSkipBackOutline,
      playSkipForwardOutline,
      refreshOutline,
      settingsOutline,
      sparklesOutline,
      stopOutline,
      trashOutline,
      downloadOutline,
      ellipsisHorizontal,
      helpCircleOutline,
      checkmarkOutline,
      documentOutline,
      musicalNoteOutline,
      timeOutline,
    });
    // Nouveau fichier choisi : on repart du début
    effect(() => {
      this.s.selectedId();
      this.selectedVerse.set(-1);
      this.stop();
      this.time.set(0);
    });
  }

  ngOnDestroy() {
    cancelAnimationFrame(this.raf);
    this.preview?.pause();
  }

  // ——— Fichiers ———

  async addFiles() {
    const n = await this.s.pickFiles();
    if (n) void this.notify(this.t('files.added', { n }));
  }

  async addFolder() {
    const n = await this.s.pickFolder();
    if (n) void this.notify(this.t('toast.folder', { n }));
  }

  async processAll() {
    await this.s.processAll();
    const jobs = this.s.jobs();
    const issues = jobs.reduce((a, j) => a + (j.verify?.filter((x) => x.status !== 'ok').length ?? 0), 0);
    void this.notify(this.t('report.batchDone', { files: jobs.filter((j) => j.status === 'exported').length, issues }));
  }

  /** Résumé de vérification d'un fichier pour la liste : [ok, à écouter, à corriger] */
  fileChecks(j: FileJob): { ok: number; warn: number; error: number } | null {
    if (!j.verify?.length) return null;
    return {
      ok: j.verify.filter((x) => x.status === 'ok').length,
      warn: j.verify.filter((x) => x.status === 'warn').length,
      error: j.verify.filter((x) => x.status === 'error').length,
    };
  }

  setUnit(unit: ExportUnit) {
    this.s.updateExport({ unit });
  }

  isFixed(item: VerifyItem): boolean {
    return !!this.job()?.fixed?.includes(`${item.surah}:${item.ayah}`);
  }

  @HostListener('dragover', ['$event'])
  onDragOver(e: DragEvent) {
    e.preventDefault();
    this.dragging.set(true);
  }

  @HostListener('dragleave', ['$event'])
  onDragLeave(e: DragEvent) {
    if (!e.relatedTarget) this.dragging.set(false);
  }

  @HostListener('drop', ['$event'])
  async onDrop(e: DragEvent) {
    e.preventDefault();
    this.dragging.set(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    const api = this.s.api;
    // Navigateur : les fichiers sont d'abord copiés sur le serveur local (pas de chemin local accessible)
    const paths = api?.uploadFiles
      ? await api.uploadFiles(files)
      : files.map((f) => api?.pathForFile(f) ?? '').filter(Boolean);
    const n = this.s.addPaths(paths);
    void this.notify(n ? this.t('files.added', { n }) : this.t('files.noneAdded'));
  }

  select(j: FileJob) {
    this.s.selectedId.set(j.id);
    void this.s.checkFile(j.id);
  }

  /** Nature d'une erreur, d'après le message brut (ffmpeg, système, moteur) */
  private errorKind(e?: string): 'missing' | 'unreadable' | 'noRecitation' | 'other' {
    if (!e) return 'other';
    if (e === 'NO_RECITATION') return 'noRecitation';
    if (/ENOENT|no such file/i.test(e)) return 'missing';
    if (
      /Invalid data|Error opening input|could not find codec|moov atom|Invalid argument|ffmpeg|\[(mp3|mov|aac|wav|ogg|matroska|flac)[^\]]*@/i.test(
        e,
      )
    )
      return 'unreadable';
    return 'other';
  }

  /** Première ligne d'un message inconnu, sans chemin ni détail technique trop long */
  private shortError(e?: string): string {
    const line = (e ?? '')
      .split('\n')[0]
      .replace(/[A-Z]:\\[^\s'"]+|\/(?:[^\s'"/]+\/)+[^\s'"]*/g, '…')
      .trim();
    return line.length > 120 ? `${line.slice(0, 117)}…` : line || this.t('status.error');
  }

  /** Conseil sous le titre d'une erreur */
  errorHelp(j: FileJob): string {
    if (j.missing) return this.t('error.missingHelp');
    return this.t(`error.${this.errorKind(j.error)}Help`);
  }

  statusLabel(j: FileJob): string {
    if (j.missing) return this.t('status.missing');
    switch (j.status) {
      case 'idle':
        return this.t('status.idle');
      case 'error':
        return this.t(`error.${this.errorKind(j.error)}`, { msg: this.shortError(j.error) });
      case 'ready':
      case 'exported': {
        if (j.verifying) return this.progressLabel(j.verifying);
        if (j.words) return this.progressLabel(j.words);
        if (j.status === 'exported') {
          const parts = [
            j.exportCount
              ? this.t('status.exported', { n: j.exportCount })
              : j.wordFiles
                ? this.t('status.exportedWords', { n: j.wordFiles })
                : this.t('status.exportedTimings'),
          ];
          return parts.join(' · ');
        }
        const surahs = [...new Set(j.verses.map((x) => x.surah))].map((n) => this.s.surahName(n)).join(', ');
        return this.t('status.ready', { n: j.verses.length, surah: surahs || '—' });
      }
      default:
        return this.progressLabel(j.progress);
    }
  }

  redo() {
    const j = this.job();
    if (!j) return;
    const surah = this.redoSurah();
    void this.s.analyze(j.id, surah ? { surah, startAyah: this.redoAyah() } : { surah: 0 });
  }

  async exportCurrent() {
    const j = this.job();
    if (!j) return;
    this.exportOpen.set(false);
    const failed = await this.s.exportJob(j.id);
    if (failed) {
      void this.notify(
        this.t('toast.exportFail', {
          msg: this.t(`error.${this.errorKind(failed)}`, { msg: this.shortError(failed) }),
        }),
      );
      return;
    }
    const after = this.s.jobs().find((x) => x.id === j.id);
    if (after?.status === 'exported')
      void this.notify(
        after.exportCount
          ? this.t('toast.exported', { n: after.exportCount, dir: this.folderName(after.exportDir) })
          : this.t('toast.timings', { dir: this.folderName(after.exportDir) }),
      );
  }

  /** Dernier dossier du chemin : un message court, le bouton « Ouvrir le dossier » donne le reste */
  private folderName(dir?: string) {
    return dir?.split(/[\\/]/).filter(Boolean).pop() ?? '';
  }

  toggleTiming(code: TimingFormat, on: boolean) {
    const cur = this.s.settings().export.timings.filter((x) => x !== code);
    this.s.updateExport({ timings: on ? [...cur, code] : cur });
  }

  undo() {
    const j = this.job();
    if (j && this.s.canUndo(j.id)) this.s.undo(j.id);
  }

  redoEdit() {
    const j = this.job();
    if (j && this.s.canRedo(j.id)) this.s.redo(j.id);
  }

  openExportDir() {
    const dir = this.job()?.exportDir;
    if (dir) void this.s.api?.openPath(dir);
  }

  async chooseOutDir() {
    const dir = await this.s.api?.pickFolder();
    if (dir) this.s.updateExport({ outDir: dir });
  }

  // ——— Lecture ———

  private get audio(): HTMLAudioElement | undefined {
    return this.audioRef()?.nativeElement;
  }

  private tick = () => {
    const a = this.audio;
    if (!a) return;
    this.time.set(a.currentTime);
    if (this.stopAt !== null && a.currentTime >= this.stopAt) {
      a.pause();
      this.stopAt = null;
    }
    // Suit le verset en cours pendant la lecture continue
    const i = this.verses().findIndex((v) => a.currentTime >= v.start && a.currentTime < v.end);
    if (i >= 0 && i !== this.selectedVerse() && this.stopAt === null) this.selectVerse(i, false);
    if (!a.paused) this.raf = requestAnimationFrame(this.tick);
  };

  onPlay() {
    this.playing.set(true);
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
  }

  onPause() {
    this.playing.set(false);
    this.time.set(this.audio?.currentTime ?? 0);
  }

  togglePlay() {
    const a = this.audio;
    if (!a) return;
    if (a.paused) {
      this.stopAt = null;
      void a.play();
    } else a.pause();
  }

  stop() {
    const a = this.audio;
    if (!a) return;
    a.pause();
    this.stopAt = null;
  }

  seek(t: number) {
    const a = this.audio;
    if (!a) return;
    a.currentTime = t;
    this.time.set(t);
  }

  playVerse(i: number, e?: Event) {
    e?.stopPropagation();
    const v = this.verses()[i];
    const a = this.audio;
    if (!v || !a) return;
    this.selectVerse(i);
    a.currentTime = v.start;
    this.stopAt = v.end;
    void a.play();
  }

  selectVerse(i: number, scroll = true) {
    this.selectedVerse.set(i);
    if (scroll) {
      setTimeout(() =>
        this.listRef()
          ?.nativeElement.querySelector(`[data-i="${i}"]`)
          ?.scrollIntoView({
            block: 'nearest',
            behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          }),
      );
    }
  }

  // ——— Retouches ———

  private update(fn: (vs: VerseSegment[]) => void) {
    const j = this.job();
    if (!j) return;
    const vs = j.verses.map((v) => ({ ...v }));
    fn(vs);
    this.s.setVerses(j.id, vs);
  }

  /** Déplace une coupure ; la coupure commune avec le verset voisin suit */
  moveEdge(index: number, edge: 'start' | 'end', time: number) {
    this.update((vs) => {
      const v = vs[index];
      if (!v) return;
      if (edge === 'start') {
        const prev = vs[index - 1];
        const shared = prev && Math.abs(prev.end - v.start) < 0.002;
        const min = prev ? (shared ? prev.start + 0.05 : 0) : 0;
        const t = Math.max(min, Math.min(v.end - 0.05, time));
        if (shared) prev.end = t;
        else if (prev && prev.end > t) prev.end = Math.max(prev.start + 0.05, t);
        v.start = t;
      } else {
        const next = vs[index + 1];
        const shared = next && Math.abs(next.start - v.end) < 0.002;
        const max = next && shared ? next.end - 0.05 : Infinity;
        const t = Math.min(max, Math.max(v.start + 0.05, time));
        if (shared) next.start = t;
        else if (next && next.start < t) next.start = Math.min(next.end - 0.05, t);
        v.end = t;
      }
    });
  }

  nudge(index: number, edge: 'start' | 'end', delta: number, e: Event) {
    e.stopPropagation();
    const v = this.verses()[index];
    if (v) this.moveEdge(index, edge, v[edge] + delta);
  }

  edgeToPlayhead(index: number, edge: 'start' | 'end', e: Event) {
    e.stopPropagation();
    this.moveEdge(index, edge, this.time());
  }

  removeVerse(index: number, e: Event) {
    e.stopPropagation();
    this.update((vs) => vs.splice(index, 1));
    this.selectedVerse.set(Math.min(index, this.verses().length - 1));
  }

  // ——— Versets manquants : placer, couper, fusionner, marquer absent ———

  private order = (v: { surah: number; ayah: number }) => v.surah * 1000 + v.ayah;

  /**
   * Place le verset `key` (absent de la liste) à la tête de lecture : il prend la fin du segment qui la contient
   * (s'il vient juste après lui) ou son début (s'il vient juste avant), ou le trou entre deux segments.
   * Rend faux si l'ordre des versets ne le permet pas à cet endroit.
   */
  placeMissing(key: string, t = this.time()): boolean {
    const [surah, ayah] = key.split(':').map(Number);
    const k = surah * 1000 + ayah;
    const vs = this.verses();
    const fresh = (start: number, end: number): VerseSegment => ({
      surah,
      ayah,
      start,
      end,
      confidence: 0,
      heard: '',
      manual: true,
    });
    let plan: ((list: VerseSegment[]) => number) | null = null;
    const i = vs.findIndex((v) => t > v.start + 0.1 && t < v.end - 0.1);
    if (i >= 0) {
      const v = vs[i];
      const prev = vs[i - 1];
      const next = vs[i + 1];
      if (this.order(v) < k && (!next || k < this.order(next)))
        plan = (list) => {
          list.splice(i + 1, 0, fresh(t, list[i].end));
          list[i].end = t;
          return i + 1;
        };
      else if (this.order(v) > k && (!prev || this.order(prev) < k))
        plan = (list) => {
          list.splice(i, 0, fresh(list[i].start, t));
          list[i + 1].start = t;
          return i;
        };
    } else {
      const j = vs.findIndex((v) => v.start >= t);
      const prev = j < 0 ? vs[vs.length - 1] : vs[j - 1];
      const next = j < 0 ? undefined : vs[j];
      if (prev && next && this.order(prev) < k && k < this.order(next) && next.start - prev.end > 0.2)
        plan = (list) => {
          list.splice(j, 0, fresh(prev.end, next.start));
          return j;
        };
    }
    if (!plan) return false;
    let at = -1;
    this.update((list) => (at = plan!(list)));
    this.setAbsent(key, false);
    this.selectVerse(at);
    return true;
  }

  place(key: string) {
    if (!this.placeMissing(key)) void this.notify(this.t('toast.placeFail', { key }));
  }

  setAbsent(key: string | string[], on: boolean) {
    const j = this.job();
    if (j) this.s.setAbsent(j.id, Array.isArray(key) ? key : [key], on);
  }

  clearAbsent() {
    const j = this.job();
    if (j?.absent?.length) this.s.setAbsent(j.id, j.absent, false);
  }

  reset() {
    const j = this.job();
    if (j) this.s.resetVerses(j.id);
  }

  // ——— Affichage ———

  fmt(t: number): string {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
  }

  /** Durée sans les centièmes (en-tête) */
  fmtShort(t: number): string {
    const m = Math.floor(t / 60);
    return `${m}:${String(Math.floor(t - m * 60)).padStart(2, '0')}`;
  }

  verseLabel(v: VerseSegment): string {
    return v.ayah === 0 ? this.t('verse.basmala') : `${v.surah}:${v.ayah}`;
  }

  text(v: VerseSegment): string {
    this.s.textVersion();
    return this.s.verseText(v.surah, v.ayah, this.s.riwayaOf(this.job()));
  }

  level(c: number): 'good' | 'fair' | 'low' {
    return c >= 0.8 ? 'good' : c >= 0.5 ? 'fair' : 'low';
  }

  surahHeader(i: number): boolean {
    const vs = this.verses();
    return i === 0 || vs[i].surah !== vs[i - 1].surah;
  }

  ayahOptions = computed(() => {
    const m = this.s.surahs()[this.redoSurah() - 1];
    return m ? Array.from({ length: m.ayahs }, (_, k) => k + 1) : [];
  });

  private async notify(message: string) {
    const t = await this.toast.create({ message, duration: 2200, position: 'bottom', cssClass: 'app-toast' });
    await t.present();
  }

  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    if (e.key === 'Escape' && this.menu()) return this.menu.set(null);
    if (this.anyDialog() || /INPUT|TEXTAREA|SELECT|ION-/.test(target.tagName)) return;
    // Annuler / rétablir les retouches
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        return this.undo();
      }
      if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        return this.redoEdit();
      }
    }
    if (!this.job()?.verses.length) return;
    const n = this.verses().length;
    const i = this.selectedVerse();
    if (e.code === 'Space') {
      e.preventDefault();
      this.togglePlay();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      this.playVerse(Math.min(n - 1, i + 1));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      this.playVerse(Math.max(0, i - 1));
    } else if (e.key === 'Enter' && i >= 0) {
      this.playVerse(i);
    } else if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      this.nextProblem(e.shiftKey ? -1 : 1);
    } else if (e.key === '[' && i >= 0) {
      this.moveEdge(i, 'start', this.time());
    } else if (e.key === ']' && i >= 0) {
      this.moveEdge(i, 'end', this.time());
    }
  }
}
