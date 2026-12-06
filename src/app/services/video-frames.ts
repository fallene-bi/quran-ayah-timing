import type { VerseSegment } from '../../../shared/types';

/**
 * Images d'une vidéo de verset (1080 × 1080) : une image sans surlignage, puis une par mot, le mot
 * récité en doré. Le navigateur met en forme l'arabe (ligatures, voyelles) mieux que ffmpeg.
 */
export interface FrameStyle {
  surahName: string;
  surahArabic: string;
  reference: string;
}

const SIZE = 1080;
const MARGIN = 110;
const FONT = '"Amiri Quran", "Amiri", serif';

export async function renderVerseFrames(v: VerseSegment, text: string, style: FrameStyle): Promise<{ png: string; at: number }[]> {
  await document.fonts.load(`64px ${FONT}`).catch(() => undefined);
  const words = v.words?.length ? v.words.map((w) => w.w) : text.split(/\s+/).filter(Boolean);
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const layout = layoutWords(ctx, words);
  const frames: { png: string; at: number }[] = [];
  const draw = (active: number) => {
    paintBackground(ctx);
    paintHeader(ctx, style);
    ctx.font = `${layout.size}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    layout.items.forEach((it, k) => {
      ctx.fillStyle = k === active ? '#e9c46a' : k < active ? '#f4efe3' : 'rgba(244, 239, 227, 0.55)';
      ctx.fillText(words[k], it.x, it.y);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  };
  frames.push({ png: draw(-1), at: 0 });
  v.words?.forEach((w, k) => frames.push({ png: draw(k), at: Math.max(0, w.start - v.start) }));
  return frames;
}

/** Place les mots de droite à gauche sur des lignes centrées ; réduit la taille si le verset est long */
function layoutWords(ctx: CanvasRenderingContext2D, words: string[]) {
  const width = SIZE - MARGIN * 2;
  const top = 250;
  const bottom = SIZE - 190;
  for (let size = 78; size >= 30; size -= 4) {
    ctx.font = `${size}px ${FONT}`;
    const space = size * 0.32;
    const lineH = size * 1.75;
    const lines: { idx: number[]; w: number }[] = [{ idx: [], w: 0 }];
    words.forEach((word, k) => {
      const ww = ctx.measureText(word).width;
      const line = lines[lines.length - 1];
      if (line.idx.length && line.w + space + ww > width) lines.push({ idx: [k], w: ww });
      else {
        line.w += (line.idx.length ? space : 0) + ww;
        line.idx.push(k);
      }
    });
    const total = lines.length * lineH;
    if (total > bottom - top && size > 30) continue;
    const items: { x: number; y: number }[] = [];
    let y = top + (bottom - top - total) / 2 + lineH / 2;
    for (const line of lines) {
      let x = SIZE / 2 + line.w / 2;
      for (const k of line.idx) {
        items[k] = { x, y };
        x -= ctx.measureText(words[k]).width + space;
      }
      y += lineH;
    }
    return { size, items };
  }
  return { size: 30, items: words.map(() => ({ x: SIZE - MARGIN, y: SIZE / 2 })) };
}

function paintBackground(ctx: CanvasRenderingContext2D) {
  const g = ctx.createLinearGradient(0, 0, SIZE, SIZE);
  g.addColorStop(0, '#0b2b28');
  g.addColorStop(1, '#123f3a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.strokeStyle = 'rgba(233, 196, 106, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(46, 46, SIZE - 92, SIZE - 92);
}

function paintHeader(ctx: CanvasRenderingContext2D, style: FrameStyle) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.direction = 'rtl';
  ctx.fillStyle = '#e9c46a';
  ctx.font = `56px ${FONT}`;
  ctx.fillText(style.surahArabic, SIZE / 2, 140);
  ctx.direction = 'ltr';
  ctx.fillStyle = 'rgba(244, 239, 227, 0.7)';
  ctx.font = '600 30px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(`${style.surahName} · ${style.reference}`, SIZE / 2, SIZE - 110);
}
