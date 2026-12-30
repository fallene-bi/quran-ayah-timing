/**
 * Vérification des fichiers exportés : chaque fichier est retranscrit par Tarteel et comparé au
 * texte attendu. On contrôle qu'il contient son verset entier (ni début ni fin coupés) et rien des
 * versets voisins.
 */
import type { AsrModel, ProgressExtra, VerifyIssue, VerifyItem, VerifyRequest } from '../../shared/types';
import { alignChunk, stripExtras } from './align';
import { buildChunks, decodePcm, frameEnergy, SAMPLE_RATE, speechRegions } from './audio';
import { loadAsr, transcribe } from './asr';
import { splitWords, type QuranText } from './quran';

export async function verifyFiles(
  req: VerifyRequest,
  q: QuranText,
  cacheDir: string,
  signal: AbortSignal,
  progress: (fraction: number, message: string, extra?: ProgressExtra) => void,
): Promise<VerifyItem[]> {
  const asr = await loadAsr(req.model, cacheDir);
  const out: VerifyItem[] = [];
  for (let i = 0; i < req.files.length; i++) {
    if (signal.aborted) throw new Error('Annulé');
    const f = req.files[i];
    try {
      const heard = await transcribeFile(f.file, req.model, asr, signal);
      out.push({ ...f, heard, ...judge(heard, f.surah, f.ayah, f.withBasmala, q) });
    } catch (e) {
      if (signal.aborted) throw e;
      out.push({
        surah: f.surah,
        ayah: f.ayah,
        file: f.file,
        status: 'error',
        detail: `Lecture impossible : ${e instanceof Error ? e.message : e}`,
        issues: [{ k: 'unreadable' }],
        heard: '',
      });
    }
    progress((i + 1) / req.files.length, `Vérification ${i + 1}/${req.files.length}`, {
      count: [i + 1, req.files.length],
    });
  }
  return out;
}

type Asr = Awaited<ReturnType<typeof loadAsr>>;

/** Transcrit un fichier entier (découpé aux pauses si plus long que ce que Whisper lit d'un coup) */
async function transcribeFile(file: string, model: AsrModel, asr: Asr, signal: AbortSignal): Promise<string> {
  const pcm = await decodePcm(file, signal);
  if (pcm.length <= 28 * SAMPLE_RATE) return transcribe(asr, model, pcm);
  const db = frameEnergy(pcm);
  const parts: string[] = [];
  for (const c of buildChunks(speechRegions(db, 0.3), db)) {
    const a = Math.max(0, Math.floor((c.start - 0.1) * SAMPLE_RATE));
    const b = Math.min(pcm.length, Math.ceil((c.end + 0.1) * SAMPLE_RATE));
    parts.push(await transcribe(asr, model, pcm.subarray(a, b)));
  }
  return parts.join(' ');
}

/** Compare la transcription au verset attendu (mots du Coran couverts, en plus ou en moins) */
export function judge(
  heard: string,
  surah: number,
  ayah: number,
  withBasmala: boolean,
  q: QuranText,
): Pick<VerifyItem, 'status' | 'detail' | 'issues'> {
  const startKey = withBasmala && surah !== 1 && surah !== 9 ? `${surah}:0` : `${surah}:${ayah}`;
  let expStart = q.verseStart.get(startKey);
  const expEnd = (q.verseStart.get(`${surah}:${ayah}`) ?? 0) + (q.verseLength.get(`${surah}:${ayah}`) ?? 0);
  if (expStart === undefined) return { status: 'error', detail: 'Verset inconnu', issues: [{ k: 'unknown' }] };
  const x = stripExtras(splitWords(heard));
  if (!x.length)
    return { status: 'error', detail: 'Aucune récitation entendue dans le fichier', issues: [{ k: 'silent' }] };
  const m = alignChunk(x, q, expStart, 10, expEnd - expStart + 10);
  if (!m || m.qe <= m.qs || m.cost > 0.5)
    return { status: 'error', detail: 'Le texte entendu ne correspond pas à ce verset', issues: [{ k: 'mismatch' }] };
  // Basmala collée au verset 1 mais non entendue : elle est dans le fichier par construction (souvent
  // dite plus bas que le reste) ; seul le verset lui-même est jugé, pour ne pas « corriger » à tort
  if (startKey !== `${surah}:${ayah}` && m.qs === q.verseStart.get(`${surah}:${ayah}`)) expStart = m.qs;
  const issues: string[] = [];
  const codes: VerifyIssue[] = [];
  let severe = false;
  const word = (n: number) => `${n} mot${n > 1 ? 's' : ''}`;
  if (m.qs > expStart) {
    codes.push({ k: 'startCut', n: m.qs - expStart });
    issues.push(`début coupé (${word(m.qs - expStart)} manquant${m.qs - expStart > 1 ? 's' : ''})`);
    severe ||= m.qs - expStart > 1;
  } else if (m.qs < expStart) {
    codes.push({ k: 'startPrev', n: expStart - m.qs });
    issues.push(`commence par ${word(expStart - m.qs)} du verset précédent`);
    severe ||= expStart - m.qs > 1;
  }
  if (m.qe < expEnd) {
    codes.push({ k: 'endCut', n: expEnd - m.qe });
    issues.push(`fin coupée (${word(expEnd - m.qe)} manquant${expEnd - m.qe > 1 ? 's' : ''})`);
    severe ||= expEnd - m.qe > 1;
  } else if (m.qe > expEnd) {
    codes.push({ k: 'endNext', n: m.qe - expEnd });
    issues.push(`déborde de ${word(m.qe - expEnd)} sur le verset suivant`);
    severe ||= m.qe - expEnd > 1;
  }
  if (!issues.length)
    return {
      status: m.cost <= 0.35 ? 'ok' : 'warn',
      detail: m.cost <= 0.35 ? 'Verset entier' : 'Verset entier, mais mal entendu par endroits',
      issues: [{ k: m.cost <= 0.35 ? 'whole' : 'unclear' }],
    };
  // Un seul mot de différence au bord : souvent un mot avalé par la transcription, à écouter
  return { status: severe ? 'error' : 'warn', detail: issues.join(', '), issues: codes };
}
