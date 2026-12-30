/**
 * Was Eddie ohne Rückfrage tun darf, entscheidet dieses Programm und nicht das Modell.
 * Jeder Werkzeugaufruf läuft hier durch (PreToolUse-Hook). Im Zweifel wird gefragt.
 */
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type Decision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; title: string; detail: string; remember: string | null };

/** never: keine Rückfragen · risky: bei allem, was etwas ändern oder nach außen gehen kann · always: bei jedem Schritt */
export type AskLevel = 'never' | 'risky' | 'always';

export interface PolicyContext {
  /** Stufe aus den Einstellungen; ohne Angabe „risky“. Gesperrtes bleibt in jeder Stufe gesperrt. */
  ask?: AskLevel;
  shell: 'ask' | 'free';
  allowRules: string[];
  /** Eddies Datenordner; darin ist nur work/ beschreibbar */
  home: string;
  work: string;
  brain: string;
  /** Ordner und Dateien, die nie gelesen oder geschrieben werden */
  forbidden: string[];
  /** je MCP-Server: Werkzeuge ohne Rückfrage */
  mcpAllow: Record<string, string[]>;
}

export function forbiddenPaths(home: string, extra: string[] = []): string[] {
  const user = homedir();
  return [
    resolve(home, 'secrets'),
    resolve(home, 'settings.json'),
    resolve(home, 'eddie.db'),
    // Einstellungen und Regeln für die Gespräche aus der Claude-App
    resolve(home, 'claude-app'),
    resolve(user, '.claude'),
    resolve(user, '.claude.json'),
    resolve(user, '.ssh'),
    resolve(user, '.gnupg'),
    resolve(user, '.aws'),
    resolve(user, '.config', 'gh'),
    resolve(user, '.netrc'),
    resolve(user, '.git-credentials'),
    '/var/lib/eddie-keeper',
    resolve(user, '.eddie-keeper'),
    '/etc/shadow',
    '/proc',
    ...extra.map((p) => resolve(p)),
  ];
}

const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
export function isInside(child: string, parent: string): boolean {
  const rel = relative(fold(resolve(parent)), fold(resolve(child)));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function expand(path: string, cwd: string): string {
  const p = path.startsWith('~') ? homedir() + path.slice(1) : path;
  return resolve(cwd, p);
}

/* ---------- Shell ---------- */

/** Befehle, die nur lesen und nichts verändern */
const READ_ONLY = new Set(['ls', 'dir', 'pwd', 'date', 'whoami', 'id', 'uname', 'hostname', 'df', 'du', 'free', 'uptime', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'stat', 'file', 'echo', 'printf', 'which', 'tree', 'sort', 'uniq', 'cut', 'tr', 'jq', 'basename', 'dirname', 'realpath', 'cal', 'true']);
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'ls-files']);

/** Der signal-cli-Dienst hat keine Anmeldung: Ein Aufruf dorthin kann Nachrichten senden */
const SIGNAL_DAEMON = /\/api\/v1\/rpc\b|(localhost|127\.0\.0\.1|\[::1\]):7583\b/i;

/** Löschen, Installieren, nach außen senden, Rechte ändern: immer fragen, nie merken */
const RISKY = [
  /(^|[\s;&|(`])(rm|rmdir|shred|dd|mkfs\S*|fdisk|parted|wipefs|truncate)(\s|$)/,
  /(^|[\s;&|(`])(sudo|su|doas|pkexec)(\s|$)/,
  /(^|[\s;&|(`])(apt|apt-get|dpkg|snap|flatpak|brew|pip3?|pipx|cargo|gem)\s+(install|remove|purge|uninstall|upgrade|autoremove)\b/,
  /(^|[\s;&|(`])(npm|pnpm|yarn)\s+[^;&|]*(-g\b|--global\b|publish\b)/,
  /(^|[\s;&|(`])(systemctl|service|reboot|shutdown|poweroff|halt|kill|pkill|killall)(\s|$)/,
  /(^|[\s;&|(`])(curl|wget|scp|sftp|rsync|ssh|nc|ncat|socat|telnet|ftp|mail|mailx|sendmail|msmtp|signal-cli)(\s|$)/,
  /(^|[\s;&|(`])git\s+[^;&|]*(push|send-email|reset\s+--hard|clean)\b/,
  /(^|[\s;&|(`])(chmod|chown|chgrp|chattr|crontab|at|useradd|usermod|passwd|visudo|iptables|nft|ufw|mount|umount|docker|podman)(\s|$)/,
  /(^|[\s;&|])find\s[^;&|]*-(delete|exec|execdir|fprint|ok)\b/,
  /\/dev\/tcp\//,
  SIGNAL_DAEMON,
];

const SECRET_HINTS = [/\.claude\b/i, /\.ssh\b/i, /\.gnupg\b/, /credentials/i, /\bsecrets\//, /eddie-keeper/, /backup\.key/, /id_(rsa|ed25519|ecdsa)/, /\/etc\/shadow/, /\/proc\/(\d+|self)\/(environ|mem)/, /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_(API_KEY|AUTH_TOKEN)/i, /eddie\.db/i, /settings\.json/i, /vault\.(key|json)/i, /ProtectedData/i];

/** Ist der Befehl so harmlos, dass er ohne Rückfrage laufen darf? */
export function isHarmless(command: string, work: string): boolean {
  if (/[`$<>\n\r\\]|\(|\)/.test(command)) return false;
  const segments = command.split(/&&|\|\||[;|&]/).map((s) => s.trim());
  if (segments.some((s) => !s)) return false;
  for (const segment of segments) {
    const words = segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    const [head, ...rest] = words;
    if (!head) return false;
    if (head === 'git') {
      if (!rest[0] || !READ_ONLY_GIT.has(rest[0])) return false;
      if (rest.some((w) => w.startsWith('--output') || (rest[0] === 'branch' && /^-[dDmM]/.test(w)))) return false;
    } else if (!READ_ONLY.has(head)) return false;
    for (const raw of rest) {
      const word = raw.replace(/^["']|["']$/g, '');
      if (word.startsWith('~') || word.includes('..')) return false;
      if (/(^|\/)\.[^./]/.test(word)) return false; // versteckte Dateien
      if (head === 'sort' && /^(-o|--output)/.test(word)) return false;
      if (head === 'find' && /^-(delete|exec|execdir|fprint|fls|ok)/.test(word)) return false;
      if ((word.startsWith('/') || /^[A-Za-z]:/.test(word)) && !isInside(word, work)) return false;
    }
  }
  return true;
}

/* ---------- PowerShell (wenn der Server ein Windows-PC ist) ---------- */

const PS_READ_ONLY = new Set(['get-childitem', 'gci', 'ls', 'dir', 'get-content', 'gc', 'cat', 'type', 'get-date', 'get-location', 'pwd', 'get-item', 'gi', 'test-path', 'select-object', 'measure-object', 'select-string', 'sort-object', 'where-object', 'format-table', 'format-list', 'write-output', 'echo', 'get-process', 'hostname', 'whoami']);

const PS_RISKY = [
  /(^|[\s;&|{(])(remove-item|rm|del|erase|rd|rmdir|ri|clear-content|clear-item|clear-recyclebin|format-volume|format)(\s|$)/i,
  /(^|[\s;&|{(])(invoke-webrequest|iwr|invoke-restmethod|irm|curl|wget|send-mailmessage|start-bitstransfer|ssh|scp|sftp|ftp)(\.exe)?(\s|$)/i,
  /(^|[\s;&|{(])(start-process|saps|start|invoke-expression|iex|invoke-command|icm|stop-process|spps|kill|taskkill|stop-computer|restart-computer|shutdown|logoff)(\.exe)?(\s|$)/i,
  /(^|[\s;&|{(])(set-executionpolicy|set-item\w*|new-service|set-service|stop-service|reg|schtasks|register-scheduledtask|takeown|icacls|net|netsh|bcdedit|diskpart|winget|choco|scoop|msiexec|install-\w+|uninstall-\w+)(\.exe)?(\s|$)/i,
  /(^|[\s;&|{(])(npm|pnpm|yarn)\s+[^;&|]*(-g\b|--global\b|publish\b)/i,
  /(^|[\s;&|{(])(pip3?|pipx|cargo|gem)\s+(install|uninstall)\b/i,
  /(^|[\s;&|{(])git\s+[^;&|]*(push|send-email|reset\s+--hard|clean)\b/i,
  /\[\s*(System\.)?(IO|Net|Diagnostics)\./i,
  SIGNAL_DAEMON,
];

export function isHarmlessPowerShell(command: string, work: string, more?: ReadonlySet<string>): boolean {
  if (/[`$<>\n\r(){}\[\]@&]/.test(command)) return false;
  const segments = command.split(/[;|]/).map((s) => s.trim());
  if (segments.some((s) => !s)) return false;
  for (const segment of segments) {
    const [head, ...rest] = segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    if (!head || !(PS_READ_ONLY.has(head.toLowerCase()) || more?.has(head.toLowerCase()))) return false;
    for (const raw of rest) {
      const word = raw.replace(/^["']|["']$/g, '');
      if (word.startsWith('~') || word.includes('..') || /(^|[\\/])\.[^.\\/]/.test(word)) return false;
      if (/^[a-z]{2,}:/i.test(word) || word.startsWith('\\\\')) return false; // env:, hklm:, Netzpfade
      if ((/^[a-z]:/i.test(word) || /^[\\/]/.test(word)) && !isInside(word, work)) return false;
    }
  }
  return true;
}

function decideShell(command: string, ctx: PolicyContext, dialect: 'bash' | 'powershell' = 'bash'): Decision {
  if (SECRET_HINTS.some((r) => r.test(command)) || ctx.forbidden.some((p) => command.includes(p))) {
    return { kind: 'deny', reason: 'Zugangsdaten und Eddies interne Dateien sind für Befehle gesperrt.' };
  }
  const ask = (remember: string | null): Decision => ({ kind: 'ask', title: 'Befehl ausführen?', detail: command, remember });
  const risky = dialect === 'powershell' ? PS_RISKY : RISKY;
  if (risky.some((r) => r.test(command))) return ask(null);
  if (dialect === 'powershell' ? isHarmlessPowerShell(command, ctx.work) : isHarmless(command, ctx.work)) return { kind: 'allow' };
  if (ctx.allowRules.includes(`shell:${command}`)) return { kind: 'allow' };
  if (ctx.shell === 'free') return { kind: 'allow' };
  return ask(`shell:${command}`);
}

/* ---------- Netz ---------- */

export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === '::1' || h === '::') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith('fe80:') || h.startsWith('::ffff:')) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return !h.includes('.') && !h.includes(':');
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export function decideFetch(input: Record<string, unknown>): Decision {
  const raw = String(input.url ?? '');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'deny', reason: 'Keine gültige Adresse.' };
  }
  if (!['http:', 'https:'].includes(url.protocol)) return { kind: 'deny', reason: 'Nur Web-Adressen.' };
  if (isPrivateHost(url.hostname)) return { kind: 'ask', title: 'Adresse im eigenen Netz aufrufen?', detail: raw, remember: null };
  // Lange Anhängsel können Daten nach außen tragen
  if (url.search.length > 80 || raw.length > 220 || url.username || url.password) {
    return { kind: 'ask', title: 'Diese Adresse aufrufen?', detail: raw, remember: null };
  }
  return { kind: 'allow' };
}

/* ---------- Dateien ---------- */

function decideRead(tool: string, input: Record<string, unknown>, ctx: PolicyContext): Decision {
  const given = [input.file_path, input.path, tool === 'Glob' ? input.pattern : undefined, input.glob].filter((v): v is string => typeof v === 'string' && v !== '');
  const paths = given.length ? given.map((p) => expand(p.replace(/[*?[{].*$/, '') || '.', ctx.work)) : [ctx.work];
  for (const p of paths) {
    if (ctx.forbidden.some((f) => isInside(p, f))) return { kind: 'deny', reason: 'Dieser Ort ist gesperrt.' };
  }
  if (tool === 'Grep') {
    const root = expand(String(input.path ?? '.'), ctx.work);
    if (ctx.forbidden.some((f) => isInside(f, root))) return { kind: 'deny', reason: 'Die Suche würde gesperrte Ordner einschließen. Gib einen engeren Ordner an.' };
  }
  return { kind: 'allow' };
}

function decideWrite(input: Record<string, unknown>, ctx: PolicyContext): Decision {
  const path = String(input.file_path ?? input.notebook_path ?? '');
  if (!path) return { kind: 'deny', reason: 'Kein Pfad angegeben.' };
  const full = expand(path, ctx.work);
  if (ctx.forbidden.some((f) => isInside(full, f))) return { kind: 'deny', reason: 'Dieser Ort ist gesperrt.' };
  if (isInside(full, ctx.work)) return { kind: 'allow' };
  if (isInside(full, ctx.brain)) return { kind: 'deny', reason: 'Schreibe ins Gehirn mit brain_write, damit die alte Fassung erhalten bleibt.' };
  if (isInside(full, ctx.home)) return { kind: 'deny', reason: 'Eddies eigene Einstellungen ändert nur der Mensch.' };
  return { kind: 'ask', title: 'Datei außerhalb des Arbeitsordners ändern?', detail: full, remember: null };
}

/* ---------- Fremde MCP-Server ---------- */

const READING_NAME = /(^|_)(get|list|read|search|find|fetch|show|status|lesen|liste|suche|fristen|kurse|inhalt|seite|dateien|aufgaben|kalender|erledigt|gewohnheiten|fokus|info|uebersicht|lektionen|vokabeln|auftraege|mitteilungen|benachrichtigungen)($|_)/i;
const CHANGING_NAME = /(add|create|delete|remove|send|reply|forward|update|write|move|trash|loeschen|hinzufuegen|aendern|erledigen|abhaken|anlegen|loggen|eintragen|papierkorb|uebertragen|setzen)/i;

/** Die eigenen Portale und Dayloop (Website-MCP): dort darf Eddie ordnen, ohne zu fragen. */
const OWN_PORTALS = /^(website|dayloop)/i;
/** Was nach außen geht, verschwindet oder Geld kostet: hier wird immer gefragt. */
const CONSEQUENCE_NAME = /(send|reply|forward|antworten|weiterleiten|delete|remove|loeschen|entfernen|trash|papierkorb|pay|buy|kaufen|bezahlen|bestellen|checkout|abgabe|abgeben|submit|publish|post|beitrag|share|teilen|abschliessen|(^|_)(api|web|run|exec)($|_))/i;
/** Ordnen, ohne dass etwas weggeht. */
const ORGANIZING_NAME = /(^|_)(markieren|gelesen|label|unlabel|add|create|anlegen|hinzufuegen|eintragen|update|aendern|setzen|erledigen|erledigt|abhaken|loggen|verschieben|draft|entwurf|archivieren|uebertragen)($|_)/i;
const AWAY = /papierkorb|trash|junk|spam|deleted|gel(ö|oe)scht/i;

function decideExternal(tool: string, input: Record<string, unknown>, ctx: PolicyContext): Decision {
  const [, server = '', ...rest] = tool.split('__');
  const name = rest.join('__');
  if (ctx.mcpAllow[server]?.includes(name)) return { kind: 'allow' };
  if (ctx.allowRules.includes(`mcp:${server}:${name}`)) return { kind: 'allow' };
  if (READING_NAME.test(name) && !CHANGING_NAME.test(name)) return { kind: 'allow' };
  // Verschieben in den Papierkorb ist Löschen
  if (OWN_PORTALS.test(server) && ORGANIZING_NAME.test(name) && !CONSEQUENCE_NAME.test(name) && !AWAY.test(JSON.stringify(input))) return { kind: 'allow' };
  return { kind: 'ask', title: `${server}: ${name} ausführen?`, detail: JSON.stringify(input, null, 2).slice(0, 1500), remember: `mcp:${server}:${name}` };
}

/* ---------- Datenabruf für die Seiten ---------- */

const CONNECTOR_READS = {
  gmail: /^mcp__claude_ai_Gmail__(search_threads|get_thread|list_labels)$/,
  sheets: /^mcp__claude_ai_Google_Sheets__(get_spreadsheet|get_values)$/,
};
export type ReadingConnector = keyof typeof CONNECTOR_READS;

/**
 * Läufe, die nur Daten für eine Seite holen (Gmail, Stundenplan): genau diese Lesewerkzeuge, sonst nichts.
 * Kein Schreiben, kein Senden, kein Netz, keine Dateien, auch nicht mit Rückfrage.
 */
export function decideConnector(connector: ReadingConnector, tool: string): Decision {
  if (tool === 'ToolSearch' || CONNECTOR_READS[connector].test(tool)) return { kind: 'allow' };
  return { kind: 'deny', reason: 'Hier wird nur gelesen.' };
}

/**
 * Ändern über eine Verbindung des Claude-Kontos: nur die vorher festgelegten Aufrufe, jeder einmal, mit genau den
 * Angaben. Gefragt wurde, bevor der Lauf begann.
 */
export function decideExact(open: string[], tool: string, input: string): Decision {
  const at = open.indexOf(`${tool} ${input}`);
  if (at < 0) return { kind: 'deny', reason: 'Nur die genannten Aufrufe, mit genau den genannten Angaben.' };
  open.splice(at, 1);
  return { kind: 'allow' };
}

/** Der Lese-Lauf beim Zusammenfassen: nur die Seite des Dienstes ansehen, sonst nichts. */
export function decideReading(tool: string): Decision {
  return tool === 'mcp__eddie__seite' ? { kind: 'allow' } : { kind: 'deny', reason: 'Beim Lesen gibt es nur die Seite.' };
}

/** Ohne Folgen und ohne Einblick in etwas vom Menschen: auch bei „Bei allem“ ohne Rückfrage */
const NEVER_ASKED = new Set(['ToolSearch', 'TodoWrite']);

/** Die Rückfrage bei „Bei allem“, wenn der Schritt sonst ohne durchginge. */
function everyStep(tool: string, input: Record<string, unknown>): Decision {
  const said = (...keys: string[]) => keys.map((k) => input[k]).filter((v) => typeof v === 'string' && v !== '').join('\n');
  const known: Record<string, [string, string]> = {
    Bash: ['Befehl ausführen?', said('command')],
    PowerShell: ['Befehl ausführen?', said('command')],
    Read: ['Datei lesen?', said('file_path')],
    Glob: ['Dateien suchen?', said('pattern', 'path')],
    Grep: ['Dateien durchsuchen?', said('pattern', 'path', 'glob')],
    Write: ['Datei ändern?', said('file_path')],
    Edit: ['Datei ändern?', said('file_path')],
    NotebookEdit: ['Datei ändern?', said('notebook_path')],
    WebSearch: ['Im Netz suchen?', said('query')],
    WebFetch: ['Seite lesen?', said('url')],
  };
  const [, server, ...rest] = tool.split('__');
  const [title, detail] = known[tool] ?? [`${server ? `${server}: ${rest.join('__')}` : tool} ausführen?`, JSON.stringify(input, null, 2).slice(0, 1500)];
  return { kind: 'ask', title, detail, remember: null };
}

/**
 * Befehle, die ihren Inhalt verstecken oder etwas entschlüsseln, fragen auch bei „Nie fragen“. Der Tresor liegt unter
 * Windows im selben Benutzerkonto; ohne Rückfrage käme ein fremder Befehl mit Umwegen an ihn heran.
 */
const HIDING = /\s-e[a-z]*\s+['"]?[A-Za-z0-9+/=]{20,}|FromBase64String|base64\s+(-d|--decode)|Unprotect|ProtectedData|Cryptography|DPAPI|Invoke-Expression|(^|[\s;&|({])iex(\s|$)/i;

/** Die Stufe aus den Einstellungen auf ein Urteil anwenden. „Gesperrt“ bleibt gesperrt. */
export function atLevel(base: Decision, tool: string, input: Record<string, unknown>, level: AskLevel = 'risky'): Decision {
  if (base.kind === 'deny') return base;
  if (level === 'never') {
    const command = String(input.command ?? '');
    if ((tool === 'Bash' || tool === 'PowerShell') && HIDING.test(command)) return { kind: 'ask', title: 'Befehl ausführen?', detail: command, remember: null };
    return { kind: 'allow' };
  }
  // Eddies eigene Werkzeuge fragen selbst, Schritt für Schritt
  if (level !== 'always' || NEVER_ASKED.has(tool) || tool.startsWith('mcp__eddie__')) return base;
  return base.kind === 'ask' ? { ...base, remember: null } : everyStep(tool, input);
}

export function decide(tool: string, input: Record<string, unknown>, ctx: PolicyContext): Decision {
  return atLevel(judgeTool(tool, input, ctx), tool, input, ctx.ask);
}

function judgeTool(tool: string, input: Record<string, unknown>, ctx: PolicyContext): Decision {
  // Eddies eigene Werkzeuge fragen selbst nach, wo sie den Zusammenhang kennen
  if (tool.startsWith('mcp__eddie__')) return { kind: 'allow' };
  if (tool.startsWith('mcp__')) return decideExternal(tool, input, ctx);
  switch (tool) {
    case 'Read':
    case 'Glob':
    case 'Grep':
      return decideRead(tool, input, ctx);
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return decideWrite(input, ctx);
    case 'Bash':
      return decideShell(String(input.command ?? ''), ctx);
    case 'PowerShell':
      return decideShell(String(input.command ?? ''), ctx, 'powershell');
    case 'WebSearch':
    case 'ToolSearch':
    case 'TodoWrite':
      return { kind: 'allow' };
    case 'WebFetch':
      return decideFetch(input);
    default:
      return { kind: 'deny', reason: `Das Werkzeug ${tool} steht Eddie nicht zur Verfügung.` };
  }
}
