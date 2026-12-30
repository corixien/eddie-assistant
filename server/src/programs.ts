/**
 * Welche Befehlsprogramme auf dem Rechner liegen, auf dem Eddie läuft. „Echte“ Programme sind die bekannten und die,
 * die der Mensch selbst installiert hat; Hilfsdateien und der Rest stehen hinter „Alle anzeigen“.
 */
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import type { Program } from '../../shared/extensions.ts';
import { findProgram } from './signal.ts';

/** Name → wozu es da ist. */
const KNOWN: Record<string, string> = {
  '7z': 'Packen und entpacken', adb: 'Android-Geräte steuern', age: 'Dateien verschlüsseln', ansible: 'Server einrichten', aws: 'Amazon-Cloud', az: 'Microsoft-Cloud', bun: 'JavaScript ausführen',
  cargo: 'Rust-Projekte', choco: 'Programme installieren', claude: 'Claude Code', code: 'Visual Studio Code', codex: 'Codex', composer: 'PHP-Pakete', curl: 'Adressen abrufen', deno: 'JavaScript ausführen', docker: 'Container',
  dotnet: '.NET', fastboot: 'Android flashen', ffmpeg: 'Video und Ton umwandeln', firebase: 'Firebase', flutter: 'Flutter-Apps', fly: 'Fly.io', flyctl: 'Fly.io', gcloud: 'Google-Cloud', gh: 'GitHub', git: 'Versionsverwaltung',
  glab: 'GitLab', go: 'Go-Programme', gradle: 'Java-Projekte bauen', heroku: 'Heroku', java: 'Java-Programme', kilo: 'Kilo Code', kubectl: 'Kubernetes', magick: 'Bilder bearbeiten', micro: 'Texteditor', mysql: 'MySQL-Datenbank',
  netlify: 'Netlify', node: 'JavaScript ausführen', npm: 'Node-Pakete', ollama: 'KI-Modelle lokal', op: '1Password', pandoc: 'Dokumente umwandeln', pip: 'Python-Pakete', pnpm: 'Node-Pakete', psql: 'PostgreSQL-Datenbank',
  pwsh: 'PowerShell', python: 'Python-Programme', python3: 'Python-Programme', rclone: 'Cloud-Speicher abgleichen', rg: 'Dateien durchsuchen', rustc: 'Rust-Compiler', scoop: 'Programme installieren', 'signal-cli': 'Signal lesen und schreiben',
  sqlite3: 'SQLite-Datenbank', ssh: 'Auf anderen Rechnern arbeiten', stripe: 'Stripe', supabase: 'Supabase', tailscale: 'Privates Netz zwischen Geräten', terraform: 'Infrastruktur', vercel: 'Vercel', winget: 'Programme installieren',
  wrangler: 'Cloudflare', yarn: 'Node-Pakete', 'yt-dlp': 'Videos herunterladen',
};

/** Beiwerk anderer Programme: nie oben, auch wenn es selbst installiert wurde. */
const HELPER = /^(pn|pnx|pnpx|npx|nodevars|refreshenv|install_tools|corepack|unins.*|setup)$|-(helper|host|connector)$|localize|^(cargo|rust|git)-/;

export interface ScanOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
}

const files = (dir: string) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};

export function scanPrograms({ env = process.env, home = homedir(), platform = process.platform }: ScanOptions = {}): Program[] {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const fold = (p: string) => path.resolve(p).toLowerCase();
  // hierhin legt nur, wer selbst etwas installiert
  const own = new Set(
    [join(home, '.local', 'bin'), join(home, 'bin'), join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'npm'), join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links')].map(fold),
  );
  const mine = (dir: string) => own.has(fold(dir)) || (fold(dir).startsWith(fold(home)) && /[\\/]\.(?!cargo)[\w-]+[\\/]bin$/i.test(dir));
  /** Ordner von Windows und die Unix-Werkzeuge von Git: nichts davon zählt, außer es ist bekannt. */
  const system = (dir: string) => windows && (/^[a-z]:\\windows(\\|$)/i.test(dir) || /\\git\\(.*\\)?(usr|mingw\d\d)\\bin$/i.test(dir));

  const found = new Map<string, Program>();
  for (const dir of dirs) {
    for (const file of files(dir)) {
      if (windows && !/\.(exe|cmd|bat)$/i.test(file)) continue;
      const name = windows ? file.replace(/\.[^.]+$/, '').toLowerCase() : file;
      // wie in der Befehlszeile: der erste Treffer im Suchpfad gilt
      if (found.has(name)) continue;
      const known = Object.hasOwn(KNOWN, name);
      if (system(dir) && !known) continue;
      found.set(name, { name, path: join(dir, file), label: known ? KNOWN[name]! : '', main: known || (!HELPER.test(name) && (mine(dir) || /-cli$/.test(name))) });
    }
  }
  // signal-cli liegt oft nirgends im Suchpfad
  if (!found.has('signal-cli')) {
    const signal = findProgram({ home, env, platform });
    const at = signal && (signal.args[1]?.replace(/[\\/]lib[\\/]\*$/, '') ?? signal.file);
    if (at) found.set('signal-cli', { name: 'signal-cli', path: at, label: KNOWN['signal-cli']!, main: true });
  }
  return [...found.values()].sort((a, b) => Number(b.main) - Number(a.main) || a.name.localeCompare(b.name));
}
