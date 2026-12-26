/** Dateien aus öffentlichen GitHub-Ablagen holen: erst das Verzeichnis (ein API-Aufruf), dann die Dateien einzeln. */

export interface TreeFile {
  path: string;
  size: number;
}

export type Fetch = typeof fetch;

const REPO = /^[\w.-]+\/[\w.-]+$/;
const REF = /^[\w.-]+(\/[\w.-]+)*$/;
const MAX_FILE = 1_000_000;
const MAX_TOTAL = 5_000_000;
const MAX_FILES = 150;

export function checkRepo(repo: string, ref: string): void {
  if (!REPO.test(repo) || repo.includes('..') || !REF.test(ref) || ref.includes('..')) throw new Error('Ungültige GitHub-Angabe');
}

/** https://github.com/owner/repo(.git)(/tree/ref/pfad) */
export function parseGitHubUrl(input: string): { repo: string; ref: string; path: string } {
  const match = input.trim().match(/^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([\w.-]+)(?:\/(.*?))?)?\/?$/);
  if (!match) throw new Error('Das ist keine GitHub-Adresse (https://github.com/name/ablage/…)');
  const path = (match[3] ?? '').replace(/(^|\/)SKILL\.md$/i, '');
  return { repo: match[1]!, ref: match[2] ?? 'HEAD', path };
}

export class GitHub {
  #fetch: Fetch;
  #trees = new Map<string, { at: number; files: TreeFile[] }>();

  constructor(fetcher: Fetch = fetch) {
    this.#fetch = fetcher;
  }

  async #get(url: string): Promise<Response> {
    const response = await this.#fetch(url, { headers: { 'user-agent': 'eddie-assistant', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) });
    if (response.status === 403 || response.status === 429) throw new Error('GitHub lässt gerade keine weiteren Abfragen zu, bitte in einer Stunde noch einmal');
    if (!response.ok) throw new Error(`GitHub antwortet mit ${response.status}`);
    return response;
  }

  /** Alle gewöhnlichen Dateien (keine Verknüpfungen, keine Untermodule). */
  async tree(repo: string, ref: string): Promise<TreeFile[]> {
    checkRepo(repo, ref);
    const key = `${repo}@${ref}`;
    const known = this.#trees.get(key);
    if (known && Date.now() - known.at < 10 * 60_000) return known.files;
    const data: any = await (await this.#get(`https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`)).json();
    const files: TreeFile[] = (data.tree ?? [])
      .filter((e: any) => e.type === 'blob' && (e.mode === '100644' || e.mode === '100755'))
      .map((e: any) => ({ path: String(e.path), size: Number(e.size ?? 0) }));
    this.#trees.set(key, { at: Date.now(), files });
    return files;
  }

  async text(repo: string, ref: string, path: string): Promise<string> {
    checkRepo(repo, ref);
    const url = `https://raw.githubusercontent.com/${repo}/${ref}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const text = await (await this.#get(url)).text();
    if (text.length > MAX_FILE) throw new Error(`${path} ist zu groß`);
    return text;
  }

  /** Alle sichtbaren Dateien unter `dir`, mit Pfaden relativ dazu. */
  async folder(repo: string, ref: string, dir: string): Promise<{ path: string; data: Buffer }[]> {
    const prefix = dir ? `${dir.replace(/\/+$/, '')}/` : '';
    const wanted = (await this.tree(repo, ref)).filter((f) => {
      if (!f.path.startsWith(prefix)) return false;
      return f.path.slice(prefix.length).split('/').every((part) => part !== '' && part !== '..' && !part.startsWith('.') && !part.includes('\\') && !part.includes(':'));
    });
    if (wanted.length > MAX_FILES || wanted.some((f) => f.size > MAX_FILE) || wanted.reduce((sum, f) => sum + f.size, 0) > MAX_TOTAL) {
      throw new Error('Das ist zu groß für einen Skill');
    }
    const out: { path: string; data: Buffer }[] = [];
    for (const file of wanted) {
      const url = `https://raw.githubusercontent.com/${repo}/${ref}/${file.path.split('/').map(encodeURIComponent).join('/')}`;
      const data = Buffer.from(await (await this.#get(url)).arrayBuffer());
      if (data.length > MAX_FILE) throw new Error(`${file.path} ist zu groß`);
      out.push({ path: file.path.slice(prefix.length), data });
    }
    return out;
  }
}
