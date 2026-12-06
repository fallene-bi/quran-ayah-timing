import { Component, ElementRef, HostListener, OnDestroy, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  IonButton,
  IonContent,
  IonIcon,
  IonInput,
  IonModal,
  IonProgressBar,
  IonSelect,
  IonSelectOption,
  IonSpinner,
  IonToggle,
  ToastController,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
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
} from 'ionicons/icons';
import type { VerseSegment } from '../../../shared/types';
import { WaveformComponent } from '../components/waveform/waveform.component';
import { SplitterService, type FileJob } from '../services/splitter.service';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
  imports: [
    FormsModule,
    IonContent,
    IonButton,
    IonIcon,
    IonProgressBar,
    IonModal,
    IonSelect,
    IonSelectOption,
    IonInput,
    IonToggle,
    IonSpinner,
    WaveformComponent,
  ],
})
export class HomePage implements OnDestroy {
  readonly s = inject(SplitterService);
  protected readonly Math = Math;
  private toast = inject(ToastController);
  private audioRef = viewChild<ElementRef<HTMLAudioElement>>('audio');
  private listRef = viewChild<ElementRef<HTMLElement>>('verseList');

  readonly selectedVerse = signal(-1);
  readonly time = signal(0);
  readonly playing = signal(false);
  readonly dragging = signal(false);
  readonly settingsOpen = signal(false);
  readonly showChunks = signal(false);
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
    const out: string[] = [];
    const first = vs[0];
    const last = vs[vs.length - 1];
    for (let s = first.surah; s <= last.surah; s++) {
      const from = s === first.surah ? Math.max(1, first.ayah) : 1;
      const to = s === last.surah ? last.ayah : meta[s - 1].ayahs;
      for (let a = from; a <= to; a++) if (!have.has(`${s}:${a}`)) out.push(`${s}:${a}`);
    }
    return out;
  });

  /** Versets dont la coupure de début est à vérifier à l'oreille */
  readonly toCheck = computed(() => this.verses().map((v, i) => (v.check ? i : -1)).filter((i) => i >= 0));

  /** Écoute la prochaine coupure à vérifier (2 s avant, pour entendre le passage d'un verset à l'autre) */
  nextCheck() {
    const list = this.toCheck();
    if (!list.length) return;
    const i = list.find((k) => k > this.selectedVerse()) ?? list[0];
    const v = this.verses()[i];
    const a = this.audio;
    this.selectVerse(i);
    if (!a) return;
    a.currentTime = Math.max(0, v.start - 2);
    this.stopAt = v.start + 2;
    void a.play();
  }

  methodLabel(v: VerseSegment): string {
    const how = { pause: 'coupure dans la pause entre deux passages', ctc: 'pas de pause nette : coupure placée par alignement forcé (CTC)', estimate: 'pas de pause nette : coupure estimée' };
    return (v.method ? how[v.method] : '') + (v.check ? ' — à vérifier à l’oreille' : '');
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
  }

  // ——— Fichiers ———

  async addFiles() {
    const n = await this.s.pickFiles();
    if (n) void this.notify(`${n} fichier${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''}`);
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
  onDrop(e: DragEvent) {
    e.preventDefault();
    this.dragging.set(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    const paths = files.map((f) => this.s.api?.pathForFile(f) ?? '').filter(Boolean);
    const n = this.s.addPaths(paths);
    void this.notify(n ? `${n} fichier${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''}` : 'Aucun nouveau fichier audio');
  }

  select(j: FileJob) {
    this.s.selectedId.set(j.id);
  }

  statusLabel(j: FileJob): string {
    switch (j.status) {
      case 'idle':
        return j.message || 'Prêt à analyser';
      case 'error':
        return j.error ?? 'Erreur';
      default:
        return j.message;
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
    await this.s.exportJob(j.id);
    const after = this.s.jobs().find((x) => x.id === j.id);
    if (after?.status === 'exported') void this.notify(`${after.exportCount} fichiers dans ${after.exportDir}`);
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
      setTimeout(() => this.listRef()?.nativeElement.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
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

  verseLabel(v: VerseSegment): string {
    return v.ayah === 0 ? 'Basmala' : `${v.surah}:${v.ayah}`;
  }

  text(v: VerseSegment): string {
    this.s.textVersion();
    return this.s.verseText(v.surah, v.ayah);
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
    if (this.settingsOpen() || /INPUT|TEXTAREA|SELECT|ION-/.test(target.tagName) || !this.job()?.verses.length) return;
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
    } else if (e.key === '[' && i >= 0) {
      this.moveEdge(i, 'start', this.time());
    } else if (e.key === ']' && i >= 0) {
      this.moveEdge(i, 'end', this.time());
    }
  }
}
