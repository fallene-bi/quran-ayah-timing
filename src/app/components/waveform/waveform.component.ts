import { Component, ElementRef, afterRenderEffect, inject, input, output, signal, viewChild } from '@angular/core';
import type { VerseSegment } from '../../../../shared/types';
import { I18nService } from '../../services/i18n.service';

/**
 * Forme d'onde : versets en bandes alternées, verset choisi en surbrillance, tête de lecture.
 * Clic = se placer (et choisir le verset), glisser une frontière = la déplacer,
 * molette = zoom autour du curseur, Maj + molette ou glisser le fond = se déplacer.
 */
@Component({
  selector: 'app-waveform',
  template: `
    <canvas
      #canvas
      (pointerdown)="down($event)"
      (pointermove)="move($event)"
      (pointerup)="up($event)"
      (pointerleave)="hover.set(-1)"
      (wheel)="wheel($event)"
      [style.cursor]="cursor()"
    ></canvas>
  `,
  styleUrl: './waveform.component.scss',
})
export class WaveformComponent {
  readonly t = inject(I18nService).t;
  readonly peaks = input<number[]>([]);
  readonly duration = input(0);
  readonly verses = input<VerseSegment[]>([]);
  readonly selected = input(-1);
  readonly time = input(0);

  readonly seek = output<number>();
  readonly pick = output<number>();
  /** Nouvelle coupure au début du verset `index` (fin du précédent si contigu) */
  readonly boundary = output<{ index: number; edge: 'start' | 'end'; time: number }>();

  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  readonly view = signal({ start: 0, end: 0 });
  readonly hover = signal(-1);
  readonly cursor = signal('pointer');
  private drag: { kind: 'edge'; index: number; edge: 'start' | 'end' } | { kind: 'pan'; x: number; start: number; end: number; moved: boolean } | null = null;
  private lastDuration = 0;

  constructor() {
    afterRenderEffect(() => {
      const d = this.duration();
      if (d !== this.lastDuration) {
        this.lastDuration = d;
        this.view.set({ start: 0, end: d });
      }
      this.draw();
    });
    // Le verset choisi depuis la liste est ramené dans la vue
    afterRenderEffect(() => {
      const v = this.verses()[this.selected()];
      const view = this.view();
      if (v && (v.start < view.start || v.end > view.end) && view.end > view.start) {
        const span = Math.max(view.end - view.start, v.end - v.start + 2);
        const start = Math.max(0, Math.min(this.duration() - span, v.start - (span - (v.end - v.start)) / 2));
        this.view.set({ start, end: start + span });
      }
    });
  }

  fmt(t: number): string {
    const m = Math.floor(t / 60);
    return `${m}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  }

  private x2t(x: number): number {
    const { start, end } = this.view();
    const w = this.canvas().nativeElement.clientWidth || 1;
    return start + (x / w) * (end - start);
  }

  private t2x(t: number, w: number): number {
    const { start, end } = this.view();
    return ((t - start) / Math.max(1e-6, end - start)) * w;
  }

  /** Frontière sous le curseur (à 6 px près) */
  private edgeAt(x: number): { index: number; edge: 'start' | 'end' } | null {
    const w = this.canvas().nativeElement.clientWidth;
    let best: { index: number; edge: 'start' | 'end'; d: number } | null = null;
    this.verses().forEach((v, index) => {
      for (const edge of ['start', 'end'] as const) {
        const d = Math.abs(this.t2x(v[edge], w) - x);
        if (d <= 6 && (!best || d < best.d)) best = { index, edge, d };
      }
    });
    return best;
  }

  private verseAt(t: number): number {
    return this.verses().findIndex((v) => t >= v.start && t < v.end);
  }

  down(e: PointerEvent) {
    const x = e.offsetX;
    const edge = this.edgeAt(x);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (edge) this.drag = { kind: 'edge', ...edge };
    else this.drag = { kind: 'pan', x, ...this.view(), moved: false };
  }

  move(e: PointerEvent) {
    const x = e.offsetX;
    if (!this.drag) {
      this.cursor.set(this.edgeAt(x) ? 'ew-resize' : 'pointer');
      this.hover.set(this.verseAt(this.x2t(x)));
      this.draw();
      return;
    }
    if (this.drag.kind === 'edge') {
      const t = Math.max(0, Math.min(this.duration(), this.x2t(x)));
      this.boundary.emit({ index: this.drag.index, edge: this.drag.edge, time: Math.round(t * 1000) / 1000 });
    } else {
      const dx = x - this.drag.x;
      if (Math.abs(dx) > 3) this.drag.moved = true;
      if (!this.drag.moved) return;
      const w = this.canvas().nativeElement.clientWidth || 1;
      const span = this.drag.end - this.drag.start;
      const start = Math.max(0, Math.min(this.duration() - span, this.drag.start - (dx / w) * span));
      this.view.set({ start, end: start + span });
    }
  }

  up(e: PointerEvent) {
    if (this.drag?.kind === 'pan' && !this.drag.moved) {
      const t = this.x2t(e.offsetX);
      this.seek.emit(t);
      const i = this.verseAt(t);
      if (i >= 0) this.pick.emit(i);
    }
    this.drag = null;
  }

  wheel(e: WheelEvent) {
    e.preventDefault();
    const { start, end } = this.view();
    const span = end - start;
    const d = this.duration();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const delta = ((e.shiftKey ? e.deltaY : e.deltaX) / 500) * span;
      const s = Math.max(0, Math.min(d - span, start + delta));
      this.view.set({ start: s, end: s + span });
      return;
    }
    const t = this.x2t(e.offsetX);
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    const newSpan = Math.max(2, Math.min(d, span * factor));
    const ratio = (t - start) / span;
    const s = Math.max(0, Math.min(d - newSpan, t - ratio * newSpan));
    this.view.set({ start: s, end: s + newSpan });
  }

  private draw() {
    const canvas = this.canvas().nativeElement;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    let h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const css = getComputedStyle(canvas);
    const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    const accent = color('--wave-accent', '#0f766e');
    const bandA = color('--wave-band-a', 'rgba(15,118,110,0.07)');
    const bandB = color('--wave-band-b', 'rgba(176,141,87,0.10)');
    const ink = color('--wave-ink', '#94a3a0');
    const d = this.duration();
    const { start, end } = this.view();
    if (!d || end <= start) return;
    // Règle graduée en bas, l'onde au-dessus
    const RULER = 20;
    const fullH = h;
    h = fullH - RULER;

    // Bandes des versets
    const verses = this.verses();
    verses.forEach((v, i) => {
      const x0 = this.t2x(v.start, w);
      const x1 = this.t2x(v.end, w);
      if (x1 < 0 || x0 > w) return;
      ctx.fillStyle = i === this.selected() ? color('--wave-selected', 'rgba(15,118,110,0.22)') : i % 2 ? bandB : bandA;
      if (i === this.hover() && i !== this.selected()) ctx.fillStyle = color('--wave-hover', 'rgba(15,118,110,0.14)');
      ctx.fillRect(x0, 0, x1 - x0, h);
      if (x1 - x0 > 26) {
        ctx.fillStyle = i === this.selected() ? accent : color('--wave-label', '#5b6b68');
        ctx.font = '600 11px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillText(v.ayah === 0 ? 'ب' : String(v.ayah), Math.max(x0, 0) + 6, 15);
      }
    });

    // Forme d'onde (enveloppe max par colonne de pixels)
    const peaks = this.peaks();
    const mid = h / 2 + 8;
    const amp = h / 2 - 16;
    if (peaks.length) {
      const perSec = peaks.length / d;
      for (let x = 0; x < w; x++) {
        const a = Math.floor(this.x2t(x) * perSec);
        const b = Math.max(a + 1, Math.floor(this.x2t(x + 1) * perSec));
        let m = 0;
        for (let k = Math.max(0, a); k < Math.min(peaks.length, b); k++) m = Math.max(m, peaks[k]);
        const t = this.x2t(x);
        const vi = this.selected();
        const inSel = vi >= 0 && verses[vi] && t >= verses[vi].start && t < verses[vi].end;
        ctx.fillStyle = inSel ? accent : ink;
        const y = Math.max(0.5, Math.sqrt(m) * amp);
        ctx.fillRect(x, mid - y, 1, y * 2);
      }
    }

    // Coupures
    ctx.lineWidth = 1;
    verses.forEach((v, i) => {
      for (const t of [v.start, v.end]) {
        const x = Math.round(this.t2x(t, w)) + 0.5;
        if (x < 0 || x > w) continue;
        ctx.strokeStyle = i === this.selected() ? accent : color('--wave-edge', 'rgba(31,42,42,0.35)');
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
    });

    // Règle : graduations toutes les ~90 px, étiquettes m:ss
    ctx.fillStyle = color('--wave-ruler-bg', 'rgba(0,0,0,0.03)');
    ctx.fillRect(0, h, w, RULER);
    ctx.fillStyle = color('--wave-edge', 'rgba(31,42,42,0.35)');
    ctx.fillRect(0, h, w, 1);
    const span = end - start;
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const step = steps.find((x) => (x / span) * w >= 90) ?? 600;
    const minor = step / 5;
    const label = color('--wave-label', '#5b6b68');
    ctx.font = '500 10.5px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
    for (let k = Math.ceil(start / minor); k * minor <= end; k++) {
      const t = k * minor;
      const x = Math.round(this.t2x(t, w)) + 0.5;
      const major = k % 5 === 0;
      ctx.fillStyle = color('--wave-edge', 'rgba(31,42,42,0.35)');
      ctx.fillRect(x, h, 1, major ? 6 : 3);
      if (major) {
        ctx.fillStyle = label;
        const m = Math.floor(t / 60);
        const sec = t - m * 60;
        ctx.fillText(`${m}:${(step < 1 ? sec.toFixed(1) : String(Math.round(sec))).padStart(step < 1 ? 4 : 2, '0')}`, x + 4, h + 14);
      }
    }

    // Tête de lecture : trait et petit repère en haut
    const px = this.t2x(this.time(), w);
    if (px >= 0 && px <= w) {
      const head = color('--wave-playhead', '#c2410c');
      ctx.fillStyle = head;
      ctx.fillRect(Math.round(px) - 0.5, 0, 1.5, fullH);
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 6);
      ctx.closePath();
      ctx.fill();
    }
  }
}
