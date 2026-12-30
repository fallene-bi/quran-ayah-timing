/**
 * Version navigateur : la même interface que le pont d'Electron (window.splitter), branchée sur le
 * serveur local (electron/server.ts, `npm run web`). Les fichiers choisis ou déposés sont copiés sur
 * le serveur, qui renvoie leur chemin : le reste de l'application ne voit pas la différence.
 */
import type { JobProgress, SplitterApi } from '../../../shared/types';

const AUDIO =
  /\.(mp3|mpeg|mpga|mp2|wav|m4a|m4b|aac|ogg|oga|opus|flac|wma|aif|aiff|caf|webm|weba|mp4|mkv|mka|amr|3gp)$/i;

export function createWebApi(token: string): SplitterApi {
  const headers = { 'Content-Type': 'application/json', 'X-QVS-Token': token };

  async function call<T>(name: string, ...args: unknown[]): Promise<T> {
    const res = await fetch(`/api/${name}`, { method: 'POST', headers, body: JSON.stringify(args) });
    const body = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as { result?: T; error?: string };
    if (!res.ok || body.error) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body.result as T;
  }

  /** Copie les fichiers sur le serveur local ; `any` : accepter toute extension (choix explicite) */
  async function uploadFiles(files: File[], any = false): Promise<string[]> {
    const out: string[] = [];
    for (const f of files) {
      if (!any && !AUDIO.test(f.name)) continue;
      const q = new URLSearchParams({
        name: f.name,
        size: String(f.size),
        mtime: String(f.lastModified),
        any: any ? '1' : '0',
      });
      const res = await fetch(`/api/upload?${q}`, { method: 'PUT', headers: { 'X-QVS-Token': token }, body: f });
      if (res.ok) out.push(((await res.json()) as { path: string }).path);
    }
    return out;
  }

  /** Sélecteur de fichiers du navigateur (fichiers, ou un dossier entier) */
  function choose(folder: boolean): Promise<File[]> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      if (folder) input.webkitdirectory = true;
      else input.accept = 'audio/*,video/*,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aac,.mpeg';
      input.addEventListener('change', () => resolve(Array.from(input.files ?? [])));
      input.addEventListener('cancel', () => resolve([]));
      input.click();
    });
  }

  const lang = () => document.documentElement.lang || 'fr';
  const ask: Record<string, string> = {
    fr: 'Dossier où enregistrer les versets découpés (sur cet ordinateur) :',
    en: 'Folder where the split verses are saved (on this computer):',
    ar: 'المجلد الذي تُحفظ فيه الآيات المقطوعة (على هذا الحاسوب):',
  };
  let outDir = '';

  return {
    web: true,
    pickFiles: async () => uploadFiles(await choose(false), true),
    pickAudioFolder: async () =>
      uploadFiles(
        (await choose(true)).sort((a, b) =>
          a.webkitRelativePath.localeCompare(b.webkitRelativePath, undefined, { numeric: true }),
        ),
      ),
    pickFolder: async () => {
      if (!outDir) outDir = await call<string>('default-out-dir');
      const dir = window.prompt(ask[lang()] ?? ask['fr'], outDir)?.trim();
      if (dir) outDir = dir;
      return dir || null;
    },
    uploadFiles: (files) => uploadFiles(files),
    pathForFile: () => '',
    mediaUrl: (p) => `/media?${new URLSearchParams({ p, t: token })}`,
    quranMeta: () => call('quran-meta'),
    verseText: (surah, ayah, riwaya) => call('verse-text', surah, ayah, riwaya),
    analyze: (id, p, options) => call('analyze', id, p, options),
    cancel: (id) => call('cancel', id),
    exportVerses: (request) => call('export', request),
    verify: (request) => call('verify', request),
    computeWords: (request) => call('words', request),
    fix: (request) => call('fix', request),
    saveSession: (session) => call('save-session', session),
    loadSession: () => call('load-session'),
    fileExists: (p) => call('file-exists', p),
    openPath: (p) => call('open-path', p),
    modelStatus: () => call('model-status'),
    defaultOutDir: () => call('default-out-dir'),
    onProgress: (callback) => {
      const source = new EventSource(`/api/events?t=${token}`);
      source.onmessage = (e) => callback(JSON.parse(e.data as string) as JobProgress);
      return () => source.close();
    },
  };
}

/** Dans le navigateur servi par `npm run web`, installe l'adaptateur avant le démarrage d'Angular */
export function installWebApi() {
  const token = document.querySelector<HTMLMetaElement>('meta[name="qvs-token"]')?.content;
  if (!window.splitter && token) window.splitter = createWebApi(token);
}
