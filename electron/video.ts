/**
 * Vidéo d'un verset : l'interface dessine une image par état (mot surligné), avec l'instant où
 * elle apparaît ; ffmpeg enchaîne ces images sur l'audio du verset (H.264 + AAC, lisible partout).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VideoRequest } from '../shared/types';
import { loudnessGain, measureLoudness, runFfmpeg } from './pipeline/audio';

export async function renderVideo(req: VideoRequest): Promise<string> {
  const v = req.verse;
  const length = v.end - v.start;
  if (!req.frames.length || length <= 0.05) throw new Error('Rien à mettre en vidéo');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qvs-video-'));
  try {
    const frames = [...req.frames].sort((a, b) => a.at - b.at);
    const lines: string[] = [];
    frames.forEach((f, k) => {
      const file = path.join(tmp, `f${String(k).padStart(4, '0')}.png`);
      fs.writeFileSync(file, Buffer.from(f.png, 'base64'));
      const until = k + 1 < frames.length ? frames[k + 1].at : length;
      lines.push(`file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`, `duration ${Math.max(0.04, until - f.at).toFixed(3)}`);
    });
    // Le démultiplexeur concat ignore la durée de la dernière image si elle n'est pas répétée
    lines.push(lines[lines.length - 2]);
    const list = path.join(tmp, 'frames.txt');
    fs.writeFileSync(list, lines.join('\n'), 'utf8');
    fs.mkdirSync(path.dirname(req.out), { recursive: true });
    const level = req.loudness ? await measureLoudness(req.path).catch(() => null) : null;
    const volume = level ? ['-af', `volume=${loudnessGain(level).toFixed(2)}dB`] : [];
    await runFfmpeg([
      '-y',
      '-f', 'concat', '-safe', '0', '-i', list,
      '-ss', v.start.toFixed(3), '-to', v.end.toFixed(3), '-i', req.path,
      '-map', '0:v', '-map', '1:a',
      '-vf', 'fps=30,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-tune', 'stillimage',
      ...volume,
      '-c:a', 'aac', '-b:a', '160k',
      '-t', length.toFixed(3),
      '-movflags', '+faststart',
      req.out,
    ]);
    return req.out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
